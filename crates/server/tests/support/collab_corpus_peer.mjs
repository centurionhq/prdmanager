// The Yjs half of `tests/collab_corpus.rs` (WO-1325). Reads one request from stdin, writes one reply.
//   generate: random editing histories, with what Yjs says about each update, snapshot and anchor
//   check:    what Rust produced, read back with Yjs
//   large:    documents at the limits of `/collab`, and what they cost in this process
import { isDeepStrictEqual } from 'node:util';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { computeBlame, decodeUpdateRanges } from '@prdm/collab';

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const bytes = (text) => new Uint8Array(Buffer.from(text, 'base64'));

function random(seed) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, pick: (items) => items[below(items.length)], chance: (p) => next() < p };
}

const PIECES = ['a', 'b', ' ', '\n', 'ñ', 'é', '€', '漢', '😀', '👩‍💻', '𝕏', 'palabra ', '- [ ] tarea\n', '# Título\n'];

function newDoc(clientId) {
  const doc = new Y.Doc({ gc: false });
  if (clientId !== undefined) doc.clientID = clientId;
  doc.getMap('fm');
  doc.getText('body');
  return doc;
}

const project = (doc) => ({ fm: doc.getMap('fm').toJSON(), body: doc.getText('body').toString() });

/** UTF-16 offsets that do not fall inside a surrogate pair: what an editor produces. */
function boundaries(text) {
  const at = [0];
  for (const char of text) at.push(at.at(-1) + char.length);
  return at;
}

function edit(doc, rng) {
  const body = doc.getText('body');
  const fm = doc.getMap('fm');
  doc.transact(() => {
    for (let i = 0, n = 1 + rng.below(3); i < n; i += 1) {
      const at = boundaries(body.toString());
      const kind = rng.below(10);
      if (kind < 5) {
        body.insert(rng.pick(at), Array.from({ length: 1 + rng.below(4) }, () => rng.pick(PIECES)).join(''));
      } else if (kind < 8 && at.length > 1) {
        const from = rng.below(at.length - 1);
        const to = Math.min(at.length - 1, from + 1 + rng.below(6));
        body.delete(at[from], at[to] - at[from]);
      } else if (kind === 8) {
        fm.set(rng.pick(['title', 'status', 'timestamp', 'ratio', 'approved', 'architects']), rng.pick(['uno', 'dos 😀', 0, -7, 2 ** 31, 1_798_700_000_000, 0.5, true, false, [], ['PRD-001', 'FR-002']]));
      } else {
        fm.delete(rng.pick(['title', 'status', 'timestamp']));
      }
    }
  });
}

/** `(client, clock, deleted)` of every UTF-16 unit of the body, tombstones included: what blame walks. */
function units(doc) {
  const out = [];
  for (let item = doc.getText('body')._start; item; item = item.right) {
    if (!(item.content instanceof Y.ContentString)) continue;
    for (let i = 0; i < item.length; i += 1) out.push([item.id.client, item.id.clock + i, item.deleted]);
  }
  return out;
}

const fieldIds = (doc) =>
  Object.fromEntries(
    [...doc.getMap('fm').keys()].map((key) => {
      const { id } = doc.getMap('fm')._map.get(key);
      return [key, [id.client, id.clock]];
    }),
  );

const anchor = (doc, index) => b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(doc.getText('body'), index)));

function resolve(doc, encoded) {
  const absolute = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes(encoded)), doc);
  return absolute ? absolute.index : null;
}

/** Yjs lists clients in the order they were encoded; the comparison is of the ranges. */
function sorted({ structRanges, deleteRanges }) {
  const by = (a, b) => a.client - b.client || (a.from ?? a.clock) - (b.from ?? b.clock);
  return { structRanges: [...structRanges].sort(by), deleteRanges: [...deleteRanges].sort(by) };
}

const ranged = (update) => ({ update: b64(update), ...decodeUpdateRanges(update) });

function history(seed) {
  const rng = random(seed);
  const server = newDoc(1);
  // Above 2^31 too: identifiers are unsigned 32-bit.
  const clients = [100 + seed, 0x8000_0000 + seed, 0xffff_fff0 - seed].map((id) => ({ doc: newDoc(id), queue: [] }));
  for (const client of clients) client.doc.on('update', (update, origin) => origin !== 'pull' && client.queue.push(update));

  const updates = [];
  const extra = [];
  // From a copy with garbage collection on: deleted content and GC structs.
  const collected = [];
  const points = [];
  const flush = (client) => {
    if (client.queue.length > 2) {
      // Non-contiguous transactions merged: the update carries a gap (`Skip`).
      extra.push(ranged(Y.mergeUpdates([client.queue[0], client.queue.at(-1)])));
    }
    for (const update of client.queue.splice(0)) {
      Y.applyUpdate(server, update);
      updates.push(ranged(update));
    }
  };

  for (let step = 0; step < 60; step += 1) {
    const client = rng.pick(clients);
    edit(client.doc, rng);
    if (rng.chance(0.5)) flush(client);
    if (rng.chance(0.25)) {
      // What a reconnecting client sends as its second sync step: new structs plus the whole delete set.
      extra.push(ranged(Y.encodeStateAsUpdate(client.doc, Y.encodeStateVector(server))));
      Y.applyUpdate(client.doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(client.doc)), 'pull');
    }
    if (step % 12 === 5) {
      flush(client);
      const forgetful = new Y.Doc();
      Y.applyUpdate(forgetful, Y.encodeStateAsUpdate(server));
      collected.push(b64(Y.encodeStateAsUpdate(forgetful)));
      const length = server.getText('body').length;
      const at = boundaries(server.getText('body').toString());
      const snapshot = Y.snapshot(server);
      points.push({
        after: updates.length,
        snapshot: b64(Y.encodeSnapshot(snapshot)),
        projection: project(server),
        anchors: [0, rng.pick(at), rng.pick(at), length].map((index) => ({ index, encoded: anchor(server, index) })),
      });
    }
  }
  for (const each of clients) flush(each);

  const late = newDoc(10);
  for (const each of [...updates].reverse()) Y.applyUpdate(late, bytes(each.update));
  if (!isDeepStrictEqual(project(late), project(server))) throw new Error('Yjs does not converge in reverse order');

  for (const point of points) {
    for (const each of point.anchors) each.atEnd = resolve(server, each.encoded);
    // As `restore.ts` does: the past document out of the current one.
    const past = Y.createDocFromSnapshot(server, Y.decodeSnapshot(bytes(point.snapshot)));
    if (!isDeepStrictEqual(project(past), point.projection)) throw new Error('Yjs does not restore its own snapshot');
  }

  // What the editor publishes: who, and a cursor as two relative positions.
  const presence = new Awareness(server);
  const cursor = Y.createRelativePositionFromTypeIndex(server.getText('body'), 0);
  presence.setLocalState({ user: { name: 'Test User 😀 [{', color: 'hsl(1, 70%, 50%)' }, cursor: { anchor: cursor, head: cursor } });
  const awareness = b64(encodeAwarenessUpdate(presence, [server.clientID]));
  presence.destroy();

  return {
    seed,
    updates,
    extra,
    collected,
    awareness,
    vector: b64(Y.encodeStateVector(server)),
    points,
    state: b64(Y.encodeStateAsUpdate(server)),
    projection: project(server),
    units: units(server),
    fieldIds: fieldIds(server),
  };
}

function check({ cases }) {
  return cases.map((each) => {
    const failures = [];
    const same = (label, a, b) => {
      if (!isDeepStrictEqual(a, b)) failures.push(label);
    };
    const doc = newDoc(2);
    Y.applyUpdate(doc, bytes(each.state));
    same('full state written by Rust', project(doc), each.projection);
    // Anchors were indexed before the edits of Rust.
    for (const made of each.anchors) same('anchor written by Rust', resolve(doc, made.encoded), made.atEnd);
    for (const edit of each.edits) {
      same('update ranges of a Rust edit', sorted(decodeUpdateRanges(bytes(edit.update))), { structRanges: edit.structRanges, deleteRanges: edit.deleteRanges });
      Y.applyUpdate(doc, bytes(edit.update));
    }
    same('Rust edits applied in Yjs', project(doc), each.edited);
    // The history with Rust's snapshots and anchors: `history` holds the same structs as Rust's copy.
    const history = newDoc(3);
    Y.applyUpdate(history, bytes(each.state));
    for (const point of each.points) {
      const past = Y.createDocFromSnapshot(history, Y.decodeSnapshot(bytes(point.snapshot)));
      same('snapshot written by Rust', project(past), point.projection);
    }
    return { seed: each.seed, failures };
  });
}

/** `keystrokes` one-character transactions with a deletion every few, over a `paste` of `size` bytes. */
function largeDocument(size, keystrokes) {
  const doc = newDoc(7);
  const body = doc.getText('body');
  const line = 'Una línea de un documento largo, con acentos y un emoji 😀.\n';
  body.insert(0, line.repeat(Math.floor(size / Buffer.byteLength(line))));
  const rng = random(99);
  let cursor = 0;
  for (let i = 0; i < keystrokes; i += 1) {
    if (i % 40 === 0) cursor = rng.below(Math.floor(body.length / line.length)) * line.length;
    if (i % 5 === 4) body.delete(cursor - 1, 1);
    else body.insert(cursor, 'x');
    cursor += i % 5 === 4 ? -1 : 1;
  }
  return doc;
}

const used = () => {
  globalThis.gc();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
};

/** Ten copies of one stored state, as the server would hold ten open documents. */
function load({ state }) {
  const stored = bytes(state);
  const before = used();
  const started = performance.now();
  const docs = Array.from({ length: 10 }, () => {
    const doc = newDoc(2);
    Y.applyUpdate(doc, stored);
    return doc;
  });
  const loadMs = (performance.now() - started) / docs.length;
  const perDocument = (used() - before) / docs.length;
  const encode = performance.now();
  Y.encodeStateAsUpdate(docs[0]);
  return { loadMs, encodeMs: performance.now() - encode, bytesPerDocument: perDocument, body: docs[0].getText('body').length };
}

const commands = {
  generate: ({ seeds }) => Array.from({ length: seeds }, (_, i) => history(i + 1)),
  check,
  large: ({ size, keystrokes }) => {
    const doc = largeDocument(size, keystrokes);
    const started = performance.now();
    computeBlame(doc, { lookupInsert: () => undefined, lookupDelete: () => undefined });
    return { state: b64(Y.encodeStateAsUpdate(doc)), projection: project(doc), blameMs: performance.now() - started };
  },
  load,
  /** Edits that cut a surrogate pair in half, which an editor does not do but the protocol allows. */
  surrogates: () =>
    [
      ['insert inside a pair', (body) => body.insert(2, 'X')],
      ['delete half a pair', (body) => body.delete(2, 1)],
      ['delete from inside a pair', (body) => body.delete(2, 2)],
    ].map(([label, cut]) => {
      const doc = newDoc(5);
      doc.getText('body').insert(0, 'a😀b');
      const seed = b64(Y.encodeStateAsUpdate(doc));
      const vector = Y.encodeStateVector(doc);
      cut(doc.getText('body'));
      const update = b64(Y.encodeStateAsUpdate(doc, vector));
      const other = newDoc(6);
      Y.applyUpdate(other, bytes(seed));
      Y.applyUpdate(other, bytes(update));
      return { label, seed, update, editor: doc.getText('body').toString(), peer: other.getText('body').toString() };
    }),
};

let input = '';
// Without it a chunk that ends inside a character turns it into U+FFFD.
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
process.stdout.write(JSON.stringify(commands[request.command](request)));
