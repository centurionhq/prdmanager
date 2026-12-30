// WO-1348: the client half of `tests/collab_process.rs`, with the app's own `@hocuspocus/provider`.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { decodeUpdateRanges } from '../../../../packages/collab/src/update-ranges.ts';

const { url, origin, cookies, project } = JSON.parse(process.argv[2]);
const name = (letter) => `${project}:00000000-0000-4000-8000-00000000000${letter}`;
const answers = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
/** Asks the Rust side for something only it can do; returns its answer. */
const ask = async (what) => {
  console.log(what);
  return (await answers.next()).value;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, predicate, ms = 15000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await sleep(20);
  }
}

const clients = [];
function client(user, document) {
  const Socket = class extends WebSocket {
    constructor(address) {
      super(address, [], { headers: { origin, cookie: cookies[user] } });
      this.on('error', () => {});
    }
  };
  const seen = { scope: null, closed: [], messages: [], connects: 0 };
  const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: Socket, delay: 100, minDelay: 100, maxDelay: 300 });
  socket.on('connect', () => (seen.connects += 1));
  const doc = new Y.Doc({ gc: false });
  const provider = new HocuspocusProvider({ name: document, document: doc, websocketProvider: socket });
  provider.on('authenticated', ({ scope }) => (seen.scope = scope));
  provider.on('close', ({ event }) => seen.closed.push(event.reason));
  provider.on('stateless', ({ payload }) => seen.messages.push(JSON.parse(payload)));
  provider.attach();
  const body = doc.getText('body');
  const one = {
    provider,
    doc,
    seen,
    body: () => body.toString(),
    fm: (key) => doc.getMap('fm').get(key),
    type: (text) => body.insert(body.length, text),
    synced: () => until(`${user} syncs`, () => provider.synced).catch((error) => { console.error(seen); throw error; }),
    saved: () => until(`${user} saves`, () => provider.unsyncedChanges === 0),
    stop: () => {
      provider.destroy();
      socket.destroy();
    },
  };
  clients.push(one);
  return one;
}

// A new document is seeded from its latest version; a waiting patch is applied to a stored one.
const editor = client('editor', name('a'));
await editor.synced();
assert.equal(editor.body(), 'semilla');
assert.equal(editor.fm('title'), 'Semilla');
assert.equal(editor.fm('status'), 'draft');
const patched = client('editor', name('c'));
await patched.synced();
assert.equal(patched.fm('status'), 'approved');

const second = client('second', name('a'));
const viewer = client('viewer', name('a'));
await Promise.all([second.synced(), viewer.synced()]);
assert.equal(viewer.seen.scope, 'readonly');

editor.provider.setAwarenessField('cursor', { anchor: 1, head: 1 });
await until('presence', () => second.provider.awareness.getStates().get(editor.doc.clientID)?.user?.name === 'Editor');

editor.type('\nde editor\n');
await editor.saved();
second.type('de second 🎈\n');
await second.saved();
const text = 'semilla\nde editor\nde second 🎈\n';
await until('both converge', () => editor.body() === text && viewer.body() === text);
await until('blame and validation', () =>
  ['blame:stale', 'validation:updated'].every((type) => second.seen.messages.some((message) => message.type === type)),
);

// Writing with the client id of someone else is refused, and nothing of it reaches anyone.
const thief = client('second', name('a'));
await thief.synced();
thief.doc.clientID = editor.doc.clientID;
thief.type('SUPLANTADO');
await until('spoofing is closed', () => thief.seen.closed.includes('Reset Connection'));
await sleep(200);
assert.equal(editor.body(), text);
thief.stop();

// The awareness of who leaves goes with it.
const gone = client('second', name('a'));
await gone.synced();
gone.provider.setAwarenessField('cursor', { anchor: 2, head: 2 });
await until('arrives', () => editor.provider.awareness.getStates().has(gone.doc.clientID));
gone.stop();
await until('leaves', () => !editor.provider.awareness.getStates().has(gone.doc.clientID));

// Killed with no warning, right after it acknowledged: nothing acknowledged is lost.
editor.type('antes de morir\n');
await editor.saved();
let connects = editor.seen.connects;
await ask('kill');
await until('reconnects', () => editor.seen.connects > connects && editor.provider.synced);
const after = client('viewer', name('a'));
await after.synced();
assert.equal(after.body(), `${text}antes de morir\n`);

// SIGTERM stores what is open before it exits.
second.type('antes de parar\n');
await second.saved();
connects = second.seen.connects;
await ask('term');
await until('reconnects again', () => second.seen.connects > connects && second.provider.synced);
second.type('despues\n');
await second.saved();
const final = `${text}antes de morir\nantes de parar\ndespues\n`;
await until('all agree', () => editor.body() === final && viewer.body() === final);

// An archived document takes no more writes at once, before the permission is looked at again.
await ask('archive');
editor.type('TARDE');
await until('dropped and let back in to read', () => editor.seen.scope === 'readonly');
await sleep(500);
assert.equal(second.body(), final);

// The rows, read as Node reads them.
const { state, rows } = JSON.parse(await ask('rows'));
const replay = new Y.Doc({ gc: false });
Y.applyUpdate(replay, Buffer.from(state, 'base64'));
for (const row of rows) {
  const update = Buffer.from(row.update, 'base64');
  const { structRanges, deleteRanges } = decodeUpdateRanges(update);
  assert.deepEqual(row.structRanges, structRanges);
  assert.deepEqual(row.deleteRanges, deleteRanges);
  Y.applyUpdate(replay, update);
}
assert.equal(replay.getText('body').toString(), final);

clients.forEach((one) => one.stop());
process.exit(0);
