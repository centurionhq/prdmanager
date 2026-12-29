/** WO-1103 (SDD-156): who may configure a source, what is read back, and refreshing a board's data. */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createConnectorFetcher } from '../../src/connectors/http-json.js';
import { createSecretBox } from '../../src/connectors/secrets.js';
import { createDesignStore } from '../../src/design/store.js';
import { useConstruirServer } from '../helpers/construir.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { fakeEgress } from '../helpers/egress.js';

const URL_ = 'https://api.soporte.test/tickets';
const INPUT = { name: 'Tickets de soporte', url: URL_, credential: 'tok-muy-secreto', minIntervalSeconds: 300 };

describe('connector API (WO-1103)', () => {
  const server = useConstruirServer();

  async function ready({ key = 'ab'.repeat(32) as string | null } = {}) {
    const { egress, requests } = fakeEgress({ [URL_]: { body: '{"abiertos":41}' } }, ['api.soporte.test', 'api.otro.test']);
    const connectorFetcher = createConnectorFetcher({ pool: server.pg.appPool, egress, secrets: createSecretBox(key ?? undefined) });
    const world = await server.setup(createFakeLlmClient([]), false, { connectorFetcher });
    const admin = await world.user({ project: 'admin' });
    const url = `${world.projectUrl()}/connectors`;
    const put = async (path: string, payload: Record<string, unknown>, cookie: string) =>
      world.app.inject({ method: 'PUT', url: path, payload, headers: await mutationHeaders(world.app, { host: new URL(server.publicUrl).host }, server.publicUrl, cookie) });
    return { ...world, admin, url, put, requests };
  }

  test('only an administrator saves a source, and the credential never comes back', async () => {
    const { url, post, get, admin, editor } = await ready();

    expect((await post(url, INPUT, editor.cookie)).statusCode).toBe(403);
    const created = await post(url, INPUT, admin.cookie);
    expect(created.statusCode).toBe(200);
    expect(created.json().connector).toMatchObject({ key: 'tickets-de-soporte', host: 'api.soporte.test', hasCredential: true, status: 'unknown' });

    const asAdmin = await get(url, admin.cookie);
    const asEditor = await get(url, editor.cookie);
    expect(asAdmin.json()).toMatchObject({ canManage: true, httpEnabled: true, credentialsEnabled: true, connectors: [{ key: 'proyecto', kind: 'internal' }, { url: URL_ }] });
    expect(asEditor.json()).toMatchObject({ canManage: false, connectors: [{ key: 'proyecto' }, { url: null }] });
    expect(created.body + asAdmin.body).not.toContain('tok-muy');
    const stored = await server.pg.ownerPool.query('SELECT secret FROM project_connectors');
    expect(stored.rows[0].secret).toMatch(/^v1\./);
    expect(stored.rows[0].secret).not.toContain('tok-muy');
    const audit = await server.pg.ownerPool.query(`SELECT action, metadata::text AS metadata FROM audit_log WHERE action LIKE 'connector.%'`);
    expect(audit.rows.map((row) => row.action)).toEqual(['connector.created']);
    expect(audit.rows[0].metadata).not.toContain('tok-muy');
  });

  test('refuses a destination that is not listed, without asking it', async () => {
    const { url, post, admin, requests } = await ready();

    const res = await post(url, { ...INPUT, url: 'https://10.0.0.4/tickets' }, admin.cookie);

    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('destination_not_allowed');
    expect(requests).toEqual([]);
  });

  test('without the key no credential is saved, and the reason is told', async () => {
    const { url, post, get, admin } = await ready({ key: null });

    const res = await post(url, INPUT, admin.cookie);

    expect(res.body).toContain('credentials_disabled');
    expect((await get(url, admin.cookie)).json()).toMatchObject({ credentialsEnabled: false, connectors: [{ key: 'proyecto' }] });
  });

  test('a saved credential does not follow the address to another host', async () => {
    const { url, post, put, admin } = await ready();
    const { connector } = (await post(url, INPUT, admin.cookie)).json();
    const change = { name: INPUT.name, url: 'https://api.otro.test/tickets', minIntervalSeconds: 300 };

    const moved = await put(`${url}/${connector.id}`, change, admin.cookie);

    expect(moved.body).toContain('credential_required_for_new_host');
    expect((await put(`${url}/${connector.id}`, { ...change, url: `${URL_}?a=1` }, admin.cookie)).json().connector).toMatchObject({ hasCredential: true });
    expect((await put(`${url}/${connector.id}`, { ...change, credential: 'otra' }, admin.cookie)).statusCode).toBe(200);
  });

  test('trying a source asks it once per interval', async () => {
    const { url, post, admin, requests } = await ready();
    const { connector } = (await post(url, INPUT, admin.cookie)).json();

    expect((await post(`${url}/${connector.id}/test`, {}, admin.cookie)).json()).toMatchObject({ asked: true, connector: { status: 'ok' } });
    expect((await post(`${url}/${connector.id}/test`, {}, admin.cookie)).json()).toMatchObject({ asked: false, retryAt: expect.any(String) });
    expect(requests).toHaveLength(1);
  });

  test('a board says how fresh its sources are and refreshes them for whoever can see it', async () => {
    const { url, post, get, admin, user, org, project, projectUrl } = await ready();
    await post(url, INPUT, admin.cookie);
    const designs = createTenantDb(server.pg.appPool).forOrg(org.id).designs;
    const design = await designs.create({ projectId: project.id, title: 'Salud', kind: 'dashboard', createdBy: admin.id });
    const html = '<p data-cn-bind="proyecto:ordenes.en_curso">0</p><p data-cn-bind="tickets-de-soporte:abiertos">0</p><p data-cn-bind="borrada:x">0</p>';
    await createDesignStore(server.pg.appPool, org.id).writeFile(design.id, { path: 'index.html', content: html, expectedVersion: null }, { createdBy: admin.id, origin: 'agent', summary: 's' });
    const viewer = await user({ project: 'viewer' });
    const data = `${projectUrl()}/designs/${design.id}/data`;

    const before = (await get(data, viewer.cookie)).json();
    expect(before.sources).toMatchObject([
      { key: 'proyecto', freshness: 'updated' },
      { key: 'tickets-de-soporte', name: 'Tickets de soporte', freshness: 'stale', fetchedAt: null },
      { key: 'borrada', freshness: 'down' },
    ]);

    const first = (await post(data, {}, viewer.cookie)).json();
    expect(first).toMatchObject({ retryAt: null, sources: [{}, { freshness: 'updated' }, {}] });
    expect((await post(data, {}, viewer.cookie)).json().retryAt).toEqual(expect.any(String));
  });
});
