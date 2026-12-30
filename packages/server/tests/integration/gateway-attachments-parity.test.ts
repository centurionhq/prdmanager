/**
 * WO-1363: the Rust gateway takes, draws and removes the files of a conversation as this server does. Both get
 * the same request, each on a conversation of its own, and must answer alike and keep the same rows.
 */
import { createTenantDb } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore } from '../../src/design/store.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';
import { pdfWith } from '../helpers/pdf.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAE0lEQVR4nGNk+P+/noGBgQEDAABSkAOBdyl3QwAAAABJRU5ErkJggg==', 'base64');
const BOUNDARY = 'xxBOUNDARYxx';
const MIB = 1024 * 1024;

type Part = { name?: string; field?: string; content: Buffer | string };

function multipart(...parts: Part[]): Buffer {
  return Buffer.concat([
    ...parts.flatMap(({ name, field = 'file', content }) => [
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="${field}"${name === undefined ? '' : `; filename="${name}"`}\r\n\r\n`),
      Buffer.from(content),
      Buffer.from('\r\n'),
    ]),
    Buffer.from(`--${BOUNDARY}--\r\n`),
  ]);
}

const FILES: [string, Buffer | string][] = [
  ['../Mi Foto Ñandú.txt', PNG],
  ['../Mi Foto Ñandú.txt', PNG],
  ['say %22hi%22.md', '# Hola\n\n😀'],
  ['a.gif', Buffer.from('47494638396105000700000000', 'hex')],
  ['a.jpg', Buffer.from('ffd8ffe000040000ffc0000b080009000b0100', 'hex')],
  ['a.webp', Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X'), Buffer.from('0a000000000000000400000600000000', 'hex')])],
  ['x.svg', '<?xml version="1.0"?><!-- c --><svg viewBox="0 0 40.6 20" onload="alert(1)"><script>alert(2)</script><a href="javascript:x"><text>a&nbsp;b &amp; c</text></a><style>@import url(http://x/y.css); rect{fill:url(http://x)}</style><foreignObject><p>no</p></foreignObject><rect width="4" height="4"/></svg>'],
  ['y.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="12px" height="7.5"><path d="M0 0L1 1"/></svg>'],
  ['bom.json', '\uFEFF {"a": "\\ud800", "b": 1e400}'],
  ['no.json', '{"a":'],
  ['page.html', '  <!DOCTYPE html><html><body>x</body></html>'],
  ['...', 'texto'],
  ['nul.txt', Buffer.from([104, 0, 105])],
  ['latin.txt', Buffer.from([0xf1, 0x61])],
  ['empty.txt', ''],
  ['broken.png', PNG.subarray(0, 12)],
  ['big.txt', 'a'.repeat(MIB + 1)],
  ['big.png', Buffer.concat([PNG, Buffer.alloc(5 * MIB)])],
  ['huge.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * MIB)])],
  ['a.pdf', pdfWith('hola mundo')],
  [`${'n'.repeat(250)}.txt`, 'largo'],
];

describe.skipIf(!GATEWAY_BIN)('gateway parity: attachments', () => {
  let parity: GatewayParity;
  let editor: ParityUser;
  let other: ParityUser;
  let viewer: ParityUser;
  let base: string;
  let designId: string;
  /** One conversation per server, the same for both otherwise. */
  let ofNode: string;
  let ofRust: string;

  beforeAll(async () => {
    // What the isolated renderer needs to find its programs and open its scope.
    const forRenderer = Object.fromEntries(['HOME', 'PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
    parity = await openGatewayParity({ model: true, vars: { PRDM_GATEWAY_AGENT: '1', ...forRenderer } });
    const org = await parity.organization();
    const project = await parity.project(org.id);
    [editor, other, viewer] = [await parity.user(org.id), await parity.user(org.id), await parity.user(org.id)];
    await parity.projectRole(project, editor.id, 'editor');
    await parity.projectRole(project, other.id, 'editor');
    await parity.projectRole(project, viewer.id, 'viewer');
    base = `/api/app/organizations/${org.slug}/projects/${project.slug}/construir/conversations`;
    const tenant = createTenantDb(parity.pg.appPool).forOrg(org.id);
    const open = async () => (await tenant.agent.conversations.create({ projectId: project.id, ownerId: editor.id, origin: 'construir' })).id;
    [ofNode, ofRust] = [await open(), await open()];
    designId = (await tenant.designs.create({ projectId: project.id, conversationId: ofNode, title: 'Alta', kind: 'landing', createdBy: editor.id })).id;
    await createDesignStore(parity.pg.appPool, org.id).writeFile(designId, { path: 'index.html', content: '<h1>Hola</h1>', expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 'x' });
  });
  afterAll(() => parity?.close());

  const host = () => new URL(parity.env.publicUrl).host;

  /** The same request to both; ids and dates are each one's own. */
  async function both(method: 'POST' | 'DELETE', path: (conversation: string) => string, { user = editor, body, type, csrf = true }: { user?: ParityUser; body?: Buffer; type?: string; csrf?: boolean } = {}) {
    const headers = csrf ? await mutationHeaders(parity.app, { host: host() }, parity.env.publicUrl, user.cookie) : { host: host(), cookie: user.cookie };
    const sent: Record<string, string> = { ...headers, 'sec-fetch-site': 'same-origin', ...(type ? { 'content-type': type } : {}) };
    const node = await parity.app.inject({ method, url: `${base}/${path(ofNode)}`, headers: sent, ...(body ? { payload: body } : {}) });
    delete sent.host;
    const rust = await fetch(`${parity.base}${base}/${path(ofRust)}`, { method, headers: sent, ...(body ? { body: new Uint8Array(body) } : {}) });
    const text = await rust.text();
    const answer = (raw: string) => (raw === '' ? null : (JSON.parse(raw) as { attachment?: Record<string, unknown> }));
    return { node: { status: node.statusCode, body: answer(node.body) }, rust: { status: rust.status, body: answer(text) } };
  }

  const own = (attachment: Record<string, unknown>) => ({ ...attachment, id: 'id', createdAt: 'date' });
  function alike({ node, rust }: Awaited<ReturnType<typeof both>>, label: string): void {
    const comparable = ({ status, body }: typeof node) => ({ status, body: body?.attachment ? { attachment: own(body.attachment) } : body });
    expect([label, comparable(rust)]).toEqual([label, comparable(node)]);
  }

  const upload = (body: Buffer, more: { user?: ParityUser; type?: string; csrf?: boolean } = {}) => both('POST', (id) => `${id}/attachments`, { type: `multipart/form-data; boundary=${BOUNDARY}`, body, ...more });

  const kept = async (conversation: string) =>
    (await parity.pg.ownerPool.query('SELECT name, media_type, bytes, content, width, height, extracted_text, path FROM attachments WHERE conversation_id = $1 ORDER BY created_at, id', [conversation])).rows;

  test('takes and refuses the same files, and keeps the same rows', async () => {
    for (const [name, content] of FILES) alike(await upload(multipart({ name, content })), name);
    expect(await kept(ofRust)).toEqual(await kept(ofNode));
    expect((await kept(ofRust)).length).toBeGreaterThan(8);
  });

  test('refuses the same requests', async () => {
    const file = multipart({ name: 'a.txt', content: 'a' });
    alike(await upload(multipart({ name: 'a.txt', field: 'other', content: 'a' })), 'another field');
    alike(await upload(multipart({ field: 'file', content: 'a' })), 'a field that is no file');
    alike(await upload(multipart()), 'no part');
    alike(await upload(Buffer.from('{}'), { type: 'application/json' }), 'not multipart');
    alike(await upload(file, { user: viewer }), 'a viewer');
    alike(await upload(file, { user: other }), "another's conversation");
    alike(await upload(file, { csrf: false }), 'no csrf token');
  });

  test('draws a marked screen and refuses what it cannot', async () => {
    const mark = { number: 1, tool: 'arrow', from: { x: 1, y: 2 }, to: { x: 30.5, y: 40 }, note: '<aquí>' };
    const capture = { designId, path: 'index.html', width: 400, height: 300, marks: [mark, { ...mark, number: 2, tool: 'rect' }] };
    const send = (body: unknown) => both('POST', (id) => `${id}/attachments/captures`, { type: 'application/json', body: Buffer.from(JSON.stringify(body)) });
    const drawn = await send(capture);
    alike(drawn, 'a capture');
    for (const [label, body] of Object.entries({
      'no marks': { ...capture, marks: [] },
      'an extra field': { ...capture, extra: 1 },
      'a null slide': { ...capture, slide: null },
      'no such design': { ...capture, designId: '6f1b2c3d-1111-4222-8333-444455556666' },
      'no such screen': { ...capture, path: 'otra.html' },
    })) alike(await send(body), label);
  });

  test('stops at twenty files and removes them alike', async () => {
    let last = await upload(multipart({ name: 'n.txt', content: 'n' }));
    for (let n = 0; n < 25 && last.node.status === 201; n += 1) last = await upload(multipart({ name: 'n.txt', content: 'n' }));
    alike(last, 'a full conversation');
    expect(last.rust.status).toBe(409);
    const ids = async (conversation: string) => (await parity.pg.ownerPool.query<{ id: string }>('SELECT id FROM attachments WHERE conversation_id = $1 ORDER BY created_at, id LIMIT 1', [conversation])).rows[0]!.id;
    const [a, b] = [await ids(ofNode), await ids(ofRust)];
    const remove = (user: ParityUser = editor) => both('DELETE', (id) => `${id}/attachments/${id === ofNode ? a : b}`, { user });
    alike(await remove(other), "another's file");
    alike(await remove(), 'removed');
    alike(await remove(), 'already gone');
    alike(await both('DELETE', (id) => `${id}/attachments/nope`), 'not an id');
    expect(await kept(ofRust)).toHaveLength((await kept(ofNode)).length);
  });
});
