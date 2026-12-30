/**
 * WO-1265..1268 (SDD-176): the Rust gateway answers the reads of files and binary content as this server does.
 */
import { createTenantDb, type OrgRepositories } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore } from '../../src/design/store.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

const NO_ID = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!GATEWAY_BIN)('gateway parity: files', () => {
  let parity: GatewayParity;
  let orgId: string;
  let orgSlug: string;
  let projectSlug: string;
  let projectId: string;
  let repos: OrgRepositories;
  let editor: ParityUser;
  let other: ParityUser;
  let viewer: ParityUser;
  let outsider: ParityUser;
  let root: string;

  beforeAll(async () => {
    parity = await openGatewayParity();
    const org = await parity.organization();
    const project = await parity.project(org.id);
    orgId = org.id;
    orgSlug = org.slug;
    projectSlug = project.slug;
    projectId = project.id;
    repos = createTenantDb(parity.pg.appPool).forOrg(org.id);
    [editor, other, viewer] = [await parity.user(org.id), await parity.user(org.id), await parity.user(org.id)];
    outsider = await parity.user((await parity.organization()).id, 'owner');
    await parity.projectRole(project, editor.id, 'editor');
    await parity.projectRole(project, other.id, 'editor');
    await parity.projectRole(project, viewer.id, 'viewer');
    root = `/api/app/organizations/${orgSlug}/projects/${projectSlug}`;
  });
  afterAll(() => parity?.close());

  async function check(cases: [string, ParityUser | undefined, number][]) {
    for (const [url, user, status] of cases) await parity.same(url, { cookie: user?.cookie, status });
  }

  const conversation = () => repos.agent.conversations.create({ ownerId: editor.id, projectId, origin: 'construir' });

  test('WO-1265: attachments are listed and downloaded', async () => {
    const own = await conversation();
    const empty = await conversation();
    const panel = await repos.agent.conversations.create({ ownerId: editor.id, projectId, origin: 'panel' });
    const limits = { maxPerConversation: 20, maxBytesPerConversation: 1_000_000, maxBytesPerOrg: 10_000_000 };
    const add = async (name: string, mediaType: string, content: Buffer, extra: { extractedText?: string; assetStem?: string } = {}) => {
      const added = await repos.attachments.add(
        { conversationId: own.id, uploadedBy: editor.id, name, mediaType, content, width: extra.assetStem ? 2 : null, height: extra.assetStem ? 3 : null, extractedText: extra.extractedText ?? null, assetStem: extra.assetStem ?? null, assetExtension: extra.assetStem ? 'svg' : null },
        limits,
      );
      if (typeof added === 'string') throw new Error(added);
      return added.id;
    };
    const files = [
      await add(`Año (final)'s "v2" *%2A.txt`, 'text/plain', Buffer.from('hola ñandú'), { extractedText: 'hola' }),
      await add('datos.json', 'application/json', Buffer.from(`{"a":"${'x'.repeat(2000)}"}`)),
      await add('logo.svg', 'image/svg+xml', Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><!--${'y'.repeat(2000)}--></svg>`), { assetStem: 'logo' }),
      await add('a.pdf', 'application/pdf', Buffer.alloc(3000, 1)),
      await add('page.html', 'text/html', Buffer.from('<script>alert(1)</script>')),
    ];
    const base = `${root}/construir/conversations`;
    const list = `${base}/${own.id}/attachments`;
    const content = (id: string, of = own.id) => `${base}/${of}/attachments/${id}/content`;

    await check([
      [list, editor, 200],
      [`${base}/${empty.id}/attachments`, editor, 200],
      ...files.map((id): [string, ParityUser, number] => [content(id), editor, 200]),
      [content(files[0]!.toUpperCase()), editor, 200],
      [list, undefined, 401],
      [list, outsider, 404],
      [list, viewer, 403],
      [`${base}/nope/attachments`, viewer, 403],
      [list, other, 404],
      [`${base}/${panel.id}/attachments`, editor, 404],
      [`${base}/nope/attachments`, editor, 404],
      [content(files[0]!), other, 404],
      [content(files[0]!, empty.id), editor, 404],
      [content(files[0]!.replaceAll('-', '')), editor, 404],
      [content('..%2F..%2Fetc%2Fpasswd'), editor, 404],
      [content(NO_ID), editor, 404],
    ]);
    expect((await fetch(parity.base + list, { method: 'POST' })).status).toBe(502);
  });

  const design = (of = projectId) => repos.designs.create({ projectId: of, title: 'Alta', kind: 'landing', createdBy: editor.id });

  test('WO-1266: an export is downloaded', async () => {
    const own = await design();
    const another = await design();
    const foreign = await design((await parity.project(orgId)).id);
    const newJob = async (designId: string) => {
      const job = await repos.jobs.createWithinLimit({ designId, kind: 'export', request: { format: 'zip' }, requestedBy: editor.id }, { since: new Date(0), max: 100 });
      return job!;
    };
    const exported = async (designId: string, fileName: string, mediaType: string, ttlSeconds = 600) => {
      const job = await newJob(designId);
      const content = Buffer.from(`${fileName} `.repeat(200));
      await repos.exports.save({ designId, jobId: job.id, format: 'zip', fileName, mediaType, content, notes: [], requestedBy: editor.id, ttlSeconds, maxBytesPerOrg: 10_000_000 });
      return job.id;
    };
    const download = (job: string, of = own.id) => `${root}/designs/${of}/exports/${job}/download`;

    const jobs = [
      await exported(own.id, 'alta.zip', 'application/zip'),
      await exported(own.id, 'alta.md', 'text/markdown; charset=utf-8'),
      await exported(own.id, 'alta.html', 'text/html; charset=utf-8'),
      await exported(own.id, 'alta.pdf', 'application/pdf'),
    ];
    const expired = await exported(own.id, 'vieja.zip', 'application/zip', -1);
    const pending = await newJob(own.id);
    const elsewhere = await exported(foreign.id, 'otra.zip', 'application/zip');

    await check([
      ...jobs.map((job): [string, ParityUser, number] => [download(job), viewer, 200]),
      [download(jobs[0]!), undefined, 401],
      [download(jobs[0]!), outsider, 404],
      [download(jobs[0]!, another.id), editor, 404],
      [download(elsewhere, foreign.id), editor, 404],
      [download(expired), editor, 404],
      [download(pending.id), editor, 404],
      [download('nope'), editor, 404],
      [download(jobs[0]!, 'nope'), editor, 404],
    ]);
  });

  const write = (designId: string, path: string, content: string, origin: 'agent' | 'manual', summary: string) =>
    createDesignStore(parity.pg.appPool, orgId).writeFile(designId, { path, content, expectedVersion: null }, { createdBy: editor.id, origin, summary });

  test('WO-1267: a design file is read', async () => {
    const own = await design();
    const another = await design();
    await write(own.id, 'index.html', `<h1>Ñandú "uno"</h1>${'<p>x</p>'.repeat(300)}`, 'manual', 'a');
    await write(own.id, 'css/a.css', 'body{}', 'manual', 'b');
    const file = (query: string, of = own.id) => `${root}/designs/${of}/file${query}`;

    await check([
      [file('?path=index.html'), viewer, 200],
      [file('?path=css%2Fa.css'), editor, 200],
      [file('?path=index.html'), undefined, 401],
      [file('?path=index.html'), outsider, 404],
      [file('?path=index.html', another.id), editor, 404],
      [file('?path=index.html', NO_ID), editor, 404],
      [file('', 'nope'), editor, 404],
      [file('?path=..%2F..%2Fetc%2Fpasswd'), editor, 404],
      [file('?path=nope.html'), editor, 404],
      [file(''), editor, 400],
      [file('?path='), editor, 400],
      [file(`?path=${'a'.repeat(201)}`), editor, 400],
      [file('?path=index.html&path=css%2Fa.css'), editor, 400],
      [file('?path=index.html&extra=1'), editor, 400],
    ]);
  });

  test('WO-1268: the revisions of a design, without the brief for anybody but its owner', async () => {
    const own = await repos.designs.create({ projectId, conversationId: (await conversation()).id, title: 'Alta', kind: 'landing', createdBy: editor.id });
    const loose = await design();
    const untouched = await design();
    for (const { id } of [own, loose]) {
      await write(id, 'index.html', '<h1>a</h1>', 'agent', 'hazlo para el cliente secreto');
      await write(id, 'b.html', '<h1>b</h1>', 'manual', 'a mano');
    }
    const revisions = (of: string) => `${root}/designs/${of}/revisions`;

    await check([
      [revisions(own.id), editor, 200],
      [revisions(own.id), other, 200],
      [revisions(own.id), viewer, 200],
      [revisions(loose.id), editor, 200],
      [revisions(untouched.id), editor, 200],
      [revisions(own.id), undefined, 401],
      [revisions(own.id), outsider, 404],
      [revisions(NO_ID), editor, 404],
    ]);
    const summaries = async (of: string, user: ParityUser) => {
      const body = (await parity.same(revisions(of), { cookie: user.cookie, status: 200 })) as { revisions: { summary: string }[] };
      return body.revisions.map(({ summary }) => summary);
    };
    expect(await summaries(own.id, editor)).toEqual(['a mano', 'hazlo para el cliente secreto']);
    expect(await summaries(own.id, other)).toEqual(['a mano', 'Cambio del diseñador']);
    expect(await summaries(loose.id, editor)).toEqual(['a mano', 'Cambio del diseñador']);
  });
});
