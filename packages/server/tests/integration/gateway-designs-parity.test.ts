/**
 * SDD-176: the Rust gateway answers the reads of designs as this server does.
 */
import { createTenantDb } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Case = [string, ParityUser | undefined, number];

describe.skipIf(!GATEWAY_BIN)('gateway parity: designs', () => {
  let parity: GatewayParity;
  let owner: ParityUser;
  let viewer: ParityUser;
  let outsider: ParityUser;
  let base: string;
  let emptyBase: string;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let repos: ReturnType<ReturnType<typeof createTenantDb>['forOrg']>;
  let designId: string;
  let foreignDesignId: string;

  const check = async (cases: Case[]) => {
    for (const [url, user, status] of cases) await parity.same(url, { cookie: user?.cookie, status });
  };
  /** Who may read it, and who is refused how. */
  const access = (url: string): Case[] => [
    [url, viewer, 200],
    [url, owner, 200],
    [url, outsider, 404],
    [url, undefined, 401],
  ];

  beforeAll(async () => {
    parity = await openGatewayParity();
    const org = await parity.organization();
    const otherOrg = await parity.organization();
    project = await parity.project(org.id);
    const empty = await parity.project(org.id);
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    outsider = await parity.user(otherOrg.id, 'owner');
    await parity.projectRole(project, viewer.id, 'viewer');
    base = `/api/app/organizations/${org.slug}/projects/${project.slug}`;
    emptyBase = `/api/app/organizations/${org.slug}/projects/${empty.slug}`;
    repos = createTenantDb(parity.pg.appPool).forOrg(org.id);

    const make = async (projectId: string, title: string) => (await repos.designs.create({ projectId, title, kind: 'web_prototype', createdBy: owner.id })).id;
    designId = await make(project.id, 'Tablero «ñ»');
    foreignDesignId = await make(empty.id, 'Ajeno');
    await repos.designs.withLockedDesign(designId, async (locked) => {
      await locked.putFile({ path: 'index.html', content: '<p data-id="a">uno</p>', createdBy: owner.id });
      await locked.putFile({ path: 'Zeta.css', content: 'p {}', createdBy: owner.id });
      await locked.addRevision({ origin: 'manual', summary: 'a mano', createdBy: owner.id });
      await locked.addRevision({ origin: 'manual', summary: 'deshacer', createdBy: owner.id, historyStep: 'undo' });
      await locked.addLock({ path: 'index.html', elementId: 'a', lockedBy: owner.id });
    });
  });
  afterAll(() => parity?.close());

  test('locks, share and the metrics of manual edits', async () => {
    const locks = `${base}/designs/${designId}/locks`;
    const share = `${base}/designs/${designId}/share`;
    const metrics = `${base}/construir-metrics`;
    await check([...access(locks), ...access(share), ...access(metrics)]);
    await check([
      [`${emptyBase}/construir-metrics`, owner, 200],
      [`${base}/designs/${foreignDesignId}/locks`, owner, 404],
      [`${base}/designs/${foreignDesignId}/share`, owner, 404],
      [`${base}/designs/nope/locks`, owner, 404],
      [`${base}/designs/nope/share`, viewer, 404],
    ]);
    const listed = (await parity.same(locks, { cookie: viewer.cookie, status: 200 })) as { locks: unknown[] };
    expect(listed.locks).toHaveLength(1);
    const totals = (await parity.same(metrics, { cookie: viewer.cookie, status: 200 })) as { totals: unknown };
    expect(totals.totals).toEqual({ manualEdits: 2, undos: 1, redos: 0 });
  });
});
