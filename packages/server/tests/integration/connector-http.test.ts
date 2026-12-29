/** WO-1102 (SDD-156): one GET to a listed destination, cached and limited, with the credential going there only. */
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createConnectorFetcher, secretBinding } from '../../src/connectors/http-json.js';
import { createSecretBox } from '../../src/connectors/secrets.js';
import { fakeEgress, type Answers } from '../helpers/egress.js';

const URL_ = 'https://api.soporte.test/tickets';
const box = createSecretBox('ab'.repeat(32))!;

describe('HTTP JSON connector (WO-1102)', () => {
  let pg: PgTestDb;

  beforeAll(async () => {
    pg = await openTestPg();
  });
  afterEach(async () => {
    await truncateAll(pg.ownerPool);
  });
  afterAll(async () => {
    await pg.close();
  });

  async function setup(answers: Answers, { url = URL_, credential = 'tok-secret' as string | null, secrets = box as typeof box | null } = {}) {
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const user = await createUserFixture(pg);
    const repo = createTenantDb(pg.appPool).forOrg(org.id).connectors;
    const connector = (await repo.create({
      projectId: project.id,
      key: 'tickets',
      createdBy: user.id,
      max: 20,
      name: 'Tickets',
      url,
      minIntervalSeconds: 300,
      secret: credential ? (id) => box.seal(credential, secretBinding(project.id, id)) : undefined,
    }))!;
    const clock = { at: new Date('2026-01-01T10:00:00Z') };
    const { egress, requests } = fakeEgress(answers, ['api.soporte.test']);
    const fetcher = createConnectorFetcher({ pool: pg.appPool, egress, secrets: secrets ?? undefined, now: () => clock.at });
    const read = () => fetcher.read(org.id, project.id, connector);
    return { read, requests, clock };
  }

  test('asks with the credential, keeps the answer and does not ask again within the interval', async () => {
    const answers: Answers = { [URL_]: { type: 'application/json', body: '{"abiertos":41}' } };
    const { read, requests, clock } = await setup(answers);

    expect(await read()).toEqual({ data: { abiertos: 41 }, fetchedAt: '2026-01-01T10:00:00.000Z', failed: false, asked: true });
    expect(await read()).toMatchObject({ data: { abiertos: 41 }, asked: false });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers).toMatchObject({ authorization: 'Bearer tok-secret', accept: 'application/json' });

    clock.at = new Date('2026-01-01T10:05:00Z');
    answers[URL_] = { status: 500 };
    expect(await read()).toEqual({ data: null, fetchedAt: '2026-01-01T10:00:00.000Z', failed: true, asked: true });
  });

  test.each([
    ['a redirect, which would take the credential elsewhere', { status: 302, location: 'https://evil.test/x' }],
    ['text that is not JSON', { body: '<html>' }],
    ['a plain value', { body: '7' }],
    ['an answer past the cap', { body: JSON.stringify({ x: 'a'.repeat(300_000) }) }],
  ])('is down on %s', async (_case, answer) => {
    const { read, requests } = await setup({ [URL_]: answer });

    expect(await read()).toMatchObject({ data: null, failed: true });
    expect(requests).toHaveLength(1);
  });

  test.each([
    ['a host that is not listed', 'https://otro.test/x'],
    ['a private address', 'https://10.0.0.4/tickets'],
  ])('sends nothing to %s', async (_case, url) => {
    const { read, requests } = await setup({}, { url });

    expect(await read()).toMatchObject({ failed: true });
    expect(requests).toEqual([]);
  });

  test('without the key, a source that needs a credential is not asked', async () => {
    const { read, requests } = await setup({ [URL_]: { body: '{}' } }, { secrets: null });

    expect(await read()).toMatchObject({ failed: true });
    expect(requests).toEqual([]);
  });

  test('one without a credential sends none', async () => {
    const { read, requests } = await setup({ [URL_]: { body: '[{"n":1}]' } }, { credential: null, secrets: null });

    expect(await read()).toMatchObject({ data: [{ n: 1 }], failed: false });
    expect(requests[0]!.headers).not.toHaveProperty('authorization');
  });
});
