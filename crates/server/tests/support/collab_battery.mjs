// WO-1324: one scenario battery, two collaboration servers. The clients are the app's own
// `@hocuspocus/provider`. Each scenario records what it saw; nothing is asserted here, the two records are
// compared at the end, so a behaviour that is wrong in both shows as equal and is read in the report.
//
//   cargo build -j 4 -p prdm-server --example collab_proto
//   DATABASE_TEST_URL=... DATABASE_TEST_MIGRATION_URL=... \
//     node --import tsx --conditions=@prdm/source crates/server/tests/support/collab_battery.mjs [node|rust]
//
// The Node target truncates the database it is given.
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as encoding from 'lib0/encoding';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { nodeTarget, rustTarget } from './collab_targets.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `false` when it did not happen in time: a scenario records that instead of failing. */
async function until(predicate, ms = 5000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) return false;
    await sleep(20);
  }
  return true;
}

const headered = (headers) =>
  class extends WebSocket {
    constructor(address) {
      super(address, [], { headers });
      // The provider drops sockets that are still connecting; without a listener `ws` kills the process.
      this.on('error', () => {});
    }
  };

const opened = [];
// Under the limits of the Node server.
const CROSSED_DOCUMENTS = 40;

function client(target, name, role, { doc = new Y.Doc({ gc: false }), socket } = {}) {
  const log = [];
  const started = Date.now();
  const note = (event, detail) => log.push({ event, detail, at: Date.now() - started });
  const provider = new HocuspocusProvider({
    name,
    document: doc,
    ...(socket ? { websocketProvider: socket } : { url: target.url, WebSocketPolyfill: headered(target.headers(role)) }),
  });
  provider.on('status', ({ status }) => note('status', status));
  provider.on('synced', () => note('synced'));
  provider.on('authenticated', ({ scope }) => note('authenticated', scope));
  provider.on('authenticationFailed', ({ reason }) => note('authenticationFailed', reason));
  provider.on('close', ({ event }) => note('close', event.reason));
  provider.on('stateless', ({ payload }) => note('stateless', payload));
  if (socket) provider.attach();
  opened.push(provider);
  const of = (event) => log.filter((entry) => entry.event === event);
  return {
    provider,
    doc,
    log,
    of,
    body: () => doc.getText('body').toString(),
    type: (text) => doc.getText('body').insert(doc.getText('body').length, text),
    synced: () => until(() => provider.synced),
    saved: () => until(() => provider.unsyncedChanges === 0),
    /** What the app's `useCollabProvider` and editor can read. */
    face: () => ({
      status: provider.configuration.websocketProvider.status,
      synced: provider.synced,
      authenticated: provider.isAuthenticated,
      unsynced: provider.unsyncedChanges,
    }),
  };
}

/** The server's copy, as a newcomer receives it. */
async function serverView(target, name) {
  const observer = client(target, name, 'editorA');
  await observer.synced();
  const view = { body: observer.body(), fm: observer.doc.getMap('fm').toJSON() };
  observer.provider.destroy();
  return view;
}

const upgradeStatus = (url, headers) =>
  new Promise((resolve) => {
    const socket = new WebSocket(url, [], { headers });
    socket.on('open', () => resolve(101) || socket.close());
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    socket.on('error', () => resolve('error'));
  });

const scenarios = {
  async auth(target) {
    const name = await target.newDocument();
    const editor = client(target, name, 'editorA');
    const viewer = client(target, name, 'viewer');
    const stranger = client(target, name, 'stranger');
    await editor.synced();
    await viewer.synced();
    await until(() => stranger.of('authenticationFailed').length > 0);
    return {
      noSession: await upgradeStatus(target.url, target.headers('nobody')),
      badOrigin: await upgradeStatus(target.url, { ...target.headers('editorA'), origin: 'https://evil.test' }),
      editor: editor.of('authenticated')[0]?.detail,
      viewer: viewer.of('authenticated')[0]?.detail,
      stranger: stranger.of('authenticationFailed')[0]?.detail,
    };
  },

  async sync(target) {
    const name = await target.newDocument();
    const writer = client(target, name, 'editorA');
    await writer.synced();
    writer.type('# Título 👩‍💻\n\nlínea 𝕏\n');
    writer.doc.getText('body').delete(0, 2);
    const fm = writer.doc.getMap('fm');
    fm.set('title', 'Uno');
    fm.set('architects', ['PRD-001']);
    fm.set('timestamp', 1_798_700_000_000);
    fm.set('approved', true);
    fm.set('ratio', 0.5);
    await writer.saved();
    return { server: await serverView(target, name) };
  },

  async twoClients(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    const b = client(target, name, 'editorB');
    await a.synced();
    await b.synced();
    a.type('base ');
    await until(() => b.body() === 'base ');
    for (let i = 0; i < 5; i += 1) {
      a.type('a');
      b.doc.getText('body').insert(0, 'b');
    }
    await a.saved();
    await b.saved();
    const converged = await until(() => a.body() === b.body());
    const server = await serverView(target, name);
    return { converged, sameAsServer: server.body === a.body(), letters: [...a.body()].sort().join('') };
  },

  async awareness(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    const b = client(target, name, 'editorB');
    await a.synced();
    await b.synced();
    const seen = () => b.provider.awareness.getStates().get(a.doc.clientID);
    a.provider.setAwarenessField('user', { name: 'Falso', color: 'red' });
    a.provider.setAwarenessField('cursor', { anchor: 1, head: 2 });
    await until(() => seen()?.cursor !== undefined, 2000);
    const state = seen() ?? null;
    if (state?.user?.color?.startsWith('hsl(')) state.color = state.user.color = 'hsl(server)';
    const late = client(target, name, 'editorA');
    await late.synced();
    const lateSeesCursor = await until(() => late.provider.awareness.getStates().get(a.doc.clientID)?.cursor !== undefined, 2000);
    a.provider.destroy();
    const removedOnLeave = await until(() => seen() === undefined, 3000);
    return { peerSees: state, lateSeesCursor, removedOnLeave };
  },

  async stateless(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    const b = client(target, name, 'editorB');
    await a.synced();
    await b.synced();
    a.type('x');
    await until(() => b.of('stateless').length > 0, 6000);
    const fromServer = [...new Set(b.of('stateless').map((entry) => entry.detail))].sort();
    const origin = await until(() => a.of('stateless').length > 0, 2000);
    a.provider.sendStateless('{"type":"from-client"}');
    await until(() => a.of('close').length > 0);
    await sleep(500);
    return {
      fromServer,
      originAlsoGetsIt: origin,
      clientSends: { closeReason: a.of('close')[0]?.detail ?? null, after: a.face(), peerGotIt: b.of('stateless').some((e) => e.detail.includes('from-client')) },
    };
  },

  async readOnly(target) {
    const name = await target.newDocument();
    const editor = client(target, name, 'editorA');
    const viewer = client(target, name, 'viewer');
    await editor.synced();
    await viewer.synced();
    editor.type('del editor');
    const receives = await until(() => viewer.body() === 'del editor');
    viewer.type(' INTRUSO');
    viewer.doc.getMap('fm').set('title', 'INTRUSO');
    await sleep(500);
    const server = await serverView(target, name);
    return { receives, server, editorSees: editor.body(), viewer: viewer.face(), closes: viewer.of('close').length };
  },

  async unsyncedChanges(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    await a.synced();
    await a.saved();
    a.type('uno ');
    const rightAfterTyping = a.provider.unsyncedChanges;
    await a.saved();
    const afterAck = a.provider.unsyncedChanges;
    const socket = a.provider.configuration.websocketProvider;
    socket.disconnect();
    await until(() => socket.status === 'disconnected');
    a.type('dos ');
    a.doc.getText('body').delete(0, 1);
    const offline = { unsynced: a.provider.unsyncedChanges > 0, synced: a.provider.synced };
    socket.connect();
    await a.synced();
    const settled = await a.saved();
    // The counter at 0 is what a client has to say "everything is saved": was it?
    const atZero = (await serverView(target, name)).body;
    await sleep(1500);
    return { rightAfterTyping, afterAck, offline, settled, savedWhenCounterSaidSo: atZero === a.body(), server: (await serverView(target, name)).body };
  },

  async closePerDocument(target) {
    const first = await target.newDocument();
    const second = await target.newDocument();
    const socket = new HocuspocusProviderWebsocket({ url: target.url, WebSocketPolyfill: headered(target.headers('editorA')) });
    const one = client(target, first, 'editorA', { socket });
    const two = client(target, second, 'editorA', { socket });
    await one.synced();
    await two.synced();
    one.type('antes');
    await one.saved();
    await target.archive(first);
    await until(() => one.of('close').length > 0);
    const atClose = { reason: one.of('close')[0]?.detail ?? null, face: one.face() };
    one.type(' DESPUÉS');
    two.type('sigue');
    const otherSaved = await two.saved();
    await sleep(1500);
    const result = {
      atClose,
      later: one.face(),
      reauthenticated: one.of('authenticated').length > 1,
      otherDocument: { saved: otherSaved, server: (await serverView(target, second)).body },
      closedServer: (await serverView(target, first)).body,
      reconnectScope: null,
    };
    const again = client(target, first, 'editorA');
    await again.synced();
    result.reconnectScope = again.of('authenticated')[0]?.detail ?? null;
    socket.destroy();
    return result;
  },

  /** A real rejection of the Node server: new content under a client id bound to another person. */
  async rejectedUpdate(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    const b = client(target, name, 'editorB');
    await a.synced();
    await b.synced();
    a.type('de A. ');
    await a.saved();
    await until(() => b.body() === 'de A. ');
    const own = b.doc.clientID;
    b.doc.clientID = a.doc.clientID;
    const from = b.log.length;
    b.type('RECHAZADO ');
    await until(() => b.of('close').length > 0);
    const atRejection = { reason: b.of('close')[0]?.detail ?? null, face: b.face() };
    b.doc.clientID = own;
    b.type('posterior ');
    await sleep(3000);
    const after3s = { face: b.face(), server: (await serverView(target, name)).body };
    // Past the provider's 30 s `messageReconnectTimeout`, twice.
    await sleep(72_000);
    const tail = b.log.slice(from);
    const count = (event) => tail.filter((entry) => entry.event === event).length;
    const reauth = tail.find((entry) => entry.event === 'authenticated');
    const first = tail.find((entry) => entry.event === 'close');
    const result = {
      atRejection,
      after3s,
      over75s: {
        // Rounded: the provider checks every 3 s.
        secondsToReconnect: reauth ? Math.round((reauth.at - first.at) / 10_000) * 10 : null,
        reconnected: count('authenticated') > 0,
        rejectedAgain: tail.filter((entry) => entry.event === 'close' && entry.detail === atRejection.reason).length > 1,
        face: b.face(),
        server: (await serverView(target, name)).body,
        localCopy: b.body(),
      },
    };
    b.provider.destroy();
    const fresh = client(target, name, 'editorB');
    await fresh.synced();
    fresh.type('con copia nueva');
    result.freshCopyRecovers = { saved: await fresh.saved(), server: (await serverView(target, name)).body };
    return result;
  },

  async serverRestart(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    const b = client(target, name, 'editorB');
    await a.synced();
    await b.synced();
    a.type('antes. ');
    await until(() => b.body() === 'antes. ');
    await a.saved();
    await target.stop();
    await until(() => !a.provider.synced && !b.provider.synced);
    const down = a.face();
    a.type('A sin servidor. ');
    b.doc.getText('body').insert(0, 'B sin servidor. ');
    await target.start();
    await until(() => a.provider.synced && b.provider.synced, 40_000);
    const settled = (await a.saved()) && (await b.saved());
    const converged = await until(() => a.body() === b.body());
    return { down: { synced: down.synced, status: down.status !== 'connected' }, settled, converged, server: (await serverView(target, name)).body.split('. ').filter(Boolean).sort() };
  },

  async idle(target) {
    const name = await target.newDocument();
    const a = client(target, name, 'editorA');
    await a.synced();
    await sleep(45_000);
    return { face: a.face(), authentications: a.of('authenticated').length, closes: a.of('close').length };
  },

  /**
   * It can end the server. The three updates of `crossed_origins` in `collab_corpus.rs`, one per frame, on
   * one document after another: the read of freed memory does not fault every time.
   */
  async crossedOrigins(target) {
    const other = await target.newDocument();
    const b = client(target, other, 'editorB');
    await b.synced();
    const updates = [
      [2, 1, 1, 0, 100, 4, 3, 3, 120, 121, 122, 4, 4, 0, 200, 4, 9, 3, 0, 1, 117, 1, 119, 1, 118, 161, 4, 15, 2, 104, 3, 1, 1, 117, 1, 119, 1, 118, 33, 1, 2, 102, 109, 5, 116, 105, 116, 108, 101, 2, 0],
      [1, 2, 4, 0, 33, 1, 2, 102, 109, 1, 107, 2, 1, 1, 4, 98, 111, 100, 121, 3, 0],
      [1, 1, 2, 0, 36, 1, 2, 102, 109, 5, 116, 105, 116, 108, 101, 1, 97, 0],
    ];
    let sent = 0;
    let rejected = 0;
    let alive = true;
    while (alive && sent < CROSSED_DOCUMENTS) {
      const name = await target.newDocument();
      const a = client(target, name, 'editorA');
      await a.synced();
      for (const update of updates) {
        const frame = encoding.createEncoder();
        encoding.writeVarString(frame, name);
        encoding.writeVarUint(frame, 0); // sync
        encoding.writeVarUint(frame, 2); // update
        encoding.writeVarUint8Array(frame, Uint8Array.from(update));
        a.provider.configuration.websocketProvider.send(encoding.toUint8Array(frame));
      }
      await sleep(50);
      if (a.of('close').some((entry) => entry.detail === 'Reset Connection')) rejected += 1;
      a.provider.destroy();
      // A newcomer makes the server encode what it has.
      const late = client(target, name, 'editorA');
      await until(() => late.provider.synced, 1000);
      late.provider.destroy();
      sent += 1;
      alive = b.of('close').length === 0 && b.provider.configuration.websocketProvider.status === 'connected';
    }
    b.type('sigue');
    const otherSaved = alive && (await b.saved());
    return { rejected, serverDied: !otherSaved, afterDocuments: otherSaved ? null : sent, otherServer: otherSaved ? (await serverView(target, other)).body : null };
  },

  /** It can end the server. A 20 KB update with 10 000 nested arrays, sent to one document. */
  async nestedUpdate(target) {
    const first = await target.newDocument();
    const second = await target.newDocument();
    const a = client(target, first, 'editorA');
    const b = client(target, second, 'editorB');
    await a.synced();
    await b.synced();
    const doc = new Y.Doc();
    doc.getMap('fm').set('k', [null]);
    const small = Buffer.from(Y.encodeStateAsUpdate(doc));
    const at = small.indexOf(Buffer.from([117, 1, 126]));
    const deep = Buffer.concat([small.subarray(0, at), Buffer.from(Array(10_000).fill([117, 1]).flat()), small.subarray(at + 2)]);
    const frame = encoding.createEncoder();
    encoding.writeVarString(frame, first);
    encoding.writeVarUint(frame, 0); // sync
    encoding.writeVarUint(frame, 2); // update
    encoding.writeVarUint8Array(frame, deep);
    a.provider.configuration.websocketProvider.send(encoding.toUint8Array(frame));
    await until(() => a.of('close').length > 0);
    await sleep(500);
    b.type('sigue');
    return { closeReason: a.of('close')[0]?.detail ?? null, otherSaved: await b.saved(), otherServer: (await serverView(target, second)).body };
  },
};

async function run(target) {
  const record = {};
  await target.start();
  try {
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) continue;
      try {
        record[name] = await scenario(target);
      } catch (error) {
        record[name] = { crashed: String(error.stack ?? error) };
      }
      for (const provider of opened.splice(0)) provider.destroy();
      console.error(`${target.name}: ${name} done`);
    }
  } finally {
    await target.close();
  }
  return record;
}

const wanted = process.argv[2];
const records = {};
for (const make of [nodeTarget, rustTarget]) {
  const target = make();
  if (wanted && target.name !== wanted) continue;
  records[target.name] = await run(target);
}
console.log(JSON.stringify(records, null, 2));
if (records.node && records.rust) {
  const differing = Object.keys(records.node).filter((key) => JSON.stringify(records.node[key]) !== JSON.stringify(records.rust[key]));
  console.log(`\nscenarios that differ: ${differing.length === 0 ? 'none' : differing.join(', ')}`);
}
process.exit(0);
