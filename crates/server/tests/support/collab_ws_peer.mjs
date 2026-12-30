// WO-1346: the client half of `tests/collab_ws.rs`, with the app's own `@hocuspocus/provider`.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as encoding from 'lib0/encoding';
import WebSocket from 'ws';
import * as Y from 'yjs';

const { url, small, revoked, origin, cookies, project } = JSON.parse(process.argv[2]);
const name = (letter) => `${project}:00000000-0000-4000-8000-00000000000${letter}`;
const answers = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const ask = async (change) => {
  console.log(change);
  await answers.next();
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, predicate, ms = 5000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await sleep(20);
  }
}

const headers = (user) => ({ origin, ...(user ? { cookie: cookies[user] } : {}) });

function client(user, document, at = url) {
  const Socket = class extends WebSocket {
    constructor(address) {
      super(address, [], { headers: headers(user) });
      this.on('error', () => {});
    }
  };
  const seen = { scope: null, denied: null, closed: [] };
  const socket = new HocuspocusProviderWebsocket({ url: at, WebSocketPolyfill: Socket });
  socket.on('close', ({ event }) => seen.closed.push(event.code));
  const doc = new Y.Doc({ gc: false });
  const provider = new HocuspocusProvider({ name: document, document: doc, websocketProvider: socket });
  provider.on('authenticated', ({ scope }) => (seen.scope = scope));
  provider.on('authenticationFailed', ({ reason }) => (seen.denied = reason));
  provider.on('close', ({ event }) => seen.closed.push(event.reason));
  provider.attach();
  const body = doc.getText('body');
  return {
    provider,
    doc,
    seen,
    body: () => body.toString(),
    type: (text) => body.insert(body.length, text),
    synced: () => until(`${user} syncs`, () => provider.synced),
    saved: () => until(`${user} saves`, () => provider.unsyncedChanges === 0),
    stop: () => {
      provider.destroy();
      socket.destroy();
    },
  };
}

const upgrade = (given) =>
  new Promise((resolve) => {
    const socket = new WebSocket(url, [], { headers: given });
    socket.on('open', () => resolve(101) || socket.close());
    socket.on('unexpected-response', (_request, response) => resolve(response.statusCode));
    socket.on('error', () => {});
  });

/** A socket the provider does not drive: the close code it gets for `frames`. */
const closeCode = (frames) =>
  new Promise((resolve) => {
    const socket = new WebSocket(small, [], { headers: headers('editor') });
    socket.on('open', () => frames.forEach((frame) => socket.send(frame)));
    socket.on('close', (code) => resolve(code));
  });

async function refusals() {
  assert.equal(await upgrade(headers(null)), 401);
  assert.equal(await upgrade({ origin, cookie: cookies.editor.replace('token-editor', 'token-second') }), 401);
  assert.equal(await upgrade({ cookie: cookies.editor }), 403);
  assert.equal(await upgrade({ origin: `${origin}.evil.test`, cookie: cookies.editor }), 403);

  const outsider = client('outsider', name('a'));
  const unknown = client('editor', name('f'));
  await until('refusals', () => outsider.seen.denied && unknown.seen.denied);
  assert.equal(outsider.seen.denied, 'permission-denied');
  assert.equal(unknown.seen.denied, 'permission-denied');
  outsider.stop();
  unknown.stop();
}

async function editingAndReading() {
  const editor = client('editor', name('a'));
  const second = client('second', name('a'));
  const viewer = client('viewer', name('a'));
  await Promise.all([editor.synced(), second.synced(), viewer.synced()]);
  assert.equal(editor.seen.scope, 'read-write');
  assert.equal(viewer.seen.scope, 'readonly');

  editor.type('hola ');
  await editor.saved();
  await until('the others read it', () => second.body() === 'hola ' && viewer.body() === 'hola ');

  viewer.type('INTRUSO');
  editor.provider.setAwarenessField('user', { name: 'Falso', color: 'red' });
  editor.provider.setAwarenessField('cursor', { anchor: 1, head: 1 });
  await until('presence arrives', () => second.provider.awareness.getStates().get(editor.doc.clientID)?.cursor);
  assert.equal(second.provider.awareness.getStates().get(editor.doc.clientID).user.name, 'Editor');
  await sleep(300);
  assert.equal(editor.body(), 'hola ');
  assert.ok(viewer.provider.unsyncedChanges > 0, 'a reader is told its change was not saved');

  const late = client('second', name('a'));
  await late.synced();
  assert.equal(late.body(), 'hola ');

  const generated = client('editor', name('b'));
  await generated.synced();
  assert.equal(generated.seen.scope, 'readonly');

  late.provider.sendStateless('from a client');
  await until('the channel is one way', () => late.seen.closed.includes('Server closed the connection'));
  for (const one of [viewer, late, generated]) one.stop();
  return { editor, second };
}

async function revocation({ editor, second }) {
  await ask('demote');
  await sleep(1000);
  editor.type('tarde ');
  await sleep(300);
  assert.equal(second.body(), 'hola ', 'a demoted editor no longer writes');

  await ask('remove');
  await until('the removed member is closed', () => second.seen.closed.includes('Server closed the connection'));
  await ask('sign-out');
  await until('the signed out socket is closed', () => editor.seen.closed.includes(4401));
  editor.stop();
  second.stop();
}

// Revoked between the permission and the join: closed at once, not at the next revalidation.
async function admission() {
  const late = client('editor', name('c'), revoked);
  await until('the revoked admission is closed', () => late.seen.closed.includes('Server closed the connection'));
  late.stop();
}

async function bounds() {
  const frame = (document, type, ...rest) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, document);
    encoding.writeVarUint(encoder, type);
    for (const value of rest) encoding.writeVarUint(encoder, value);
    return encoding.toUint8Array(encoder);
  };
  // Six messages for documents that never authenticate, where five may wait.
  assert.equal(await closeCode(Array(6).fill(frame(name('a'), 3))), 4205);
  // The connection is cut with the message unread, so the 1009 of Node may not arrive (1006).
  assert.ok([1006, 1009].includes(await closeCode([new Uint8Array(1024 * 1024 + 1)])));
  assert.equal(await closeCode([new Uint8Array([200])]), 4205);
  assert.equal(await closeCode([]), 4408);

  const first = client('viewer', name('a'), small);
  await first.synced();
  const extra = client('viewer', name('c'), small);
  await until('one connection per user', () => extra.seen.closed.includes('Server closed the connection'));
  extra.stop();
  first.stop();

  const fast = client('second', name('c'), small);
  await fast.synced();
  for (let i = 0; i < 6; i += 1) {
    fast.type('x');
    await sleep(10);
  }
  await until('three updates a second', () => fast.seen.closed.includes('Reset Connection'));
  fast.stop();
}

await refusals();
await admission();
const open = await editingAndReading();
await bounds();
await revocation(open);
process.exit(0);
