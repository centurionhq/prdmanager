// The Node half of `tests/yjs_roundtrip.rs`: builds a synthetic collaborative document with the real editor
// schema (`@prdm/collab`), and checks what Rust wrote back. Reads one JSON request from stdin, writes one reply.
// Every client id is fixed, so both commands rebuild the very same document.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyProjection, createCommentAnchor, createDocumentYDoc, decodeUpdateRanges, projectDoc, resolveCommentAnchor } from '@prdm/collab';
import * as Y from 'yjs';

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const bytes = (text) => new Uint8Array(Buffer.from(text, 'base64'));

/** `from`'s whole state in a new document that writes as `clientID`. */
function fork(from, clientID) {
  const doc = createDocumentYDoc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(from));
  doc.clientID = clientID;
  return doc;
}

/** Runs `change` and returns only what it wrote, like a row of `doc_updates`. */
function capture(doc, change) {
  const before = Y.encodeStateVector(doc);
  change(doc.getText('body'), doc.getMap('fm'));
  return Y.encodeStateAsUpdate(doc, before);
}

/** A working state (the seed plus one person's edits) and two later rows, one of them from a second person. */
function seed() {
  const doc = createDocumentYDoc();
  doc.clientID = 1001;
  applyProjection(doc, {
    title: 'Diseño — migración 🚀',
    fields: {
      id: 'SDD-900',
      status: 'draft',
      architects: ['PRD-001', 'FR-002'],
      empty_list: [],
      priority: 3,
      negative: -7,
      ratio: 0.1,
      timestamp: 1_798_600_000_000,
      approved: false,
      doomed: 'removed by Rust',
    },
    body: '## Resumen\n\nUna línea con ñ, 漢字 y 👩‍💻 en medio.\n\nPárrafo que se borrará.\n\n## Tareas\n\n- [ ] Primera\n',
  });
  const earlier = Y.snapshot(doc);
  const earlierBody = projectDoc(doc).body;
  const body = doc.getText('body');
  const doomed = 'Párrafo que se borrará.\n\n';
  body.delete(body.toString().indexOf(doomed), doomed.length);
  const workingState = Y.encodeStateAsUpdate(doc);

  const other = fork(doc, 1002);
  const tail = [
    capture(other, (text, fm) => {
      text.insert(text.length, '- [ ] Segunda, de otra persona ✅\n');
      fm.set('status', 'active');
    }),
    capture(other, (text) => text.delete(text.toString().indexOf('en medio'), 'en medio'.length)),
  ];
  for (const row of tail) Y.applyUpdate(doc, row);

  const quoted = 'Segunda, de otra persona';
  const start = doc.getText('body').toString().indexOf(quoted);
  const anchor = createCommentAnchor(doc, start, start + quoted.length);
  return { doc, workingState, tail, earlier, earlierBody, anchor, quoted };
}

/** What Node types while Rust is editing its own copy. */
function concurrentEdit(doc) {
  doc.clientID = 1003;
  return capture(doc, (text, fm) => {
    text.insert(0, '> Nota escrita a la vez en Node 📝\n\n');
    fm.set('reviewer', 'dev:ana');
    fm.set('priority', 5);
  });
}

function check({ rustClient, diff, full, projection, stateVector }) {
  const { doc, earlier, earlierBody, anchor, quoted } = seed();
  const original = Y.encodeStateVector(doc);

  // 1. The diff alone, on top of the document Node already had.
  const patched = fork(doc, 2001);
  Y.applyUpdate(patched, bytes(diff));
  assert.deepStrictEqual(projectDoc(patched), projection, 'diff applied in Node');

  // 2. The whole state Rust encoded, loaded from nothing as the server loads `working_state`.
  const loaded = createDocumentYDoc();
  Y.applyUpdate(loaded, bytes(full));
  assert.deepStrictEqual(projectDoc(loaded), projection, 'full state loaded in Node');
  assert.deepStrictEqual(Y.decodeStateVector(Y.encodeStateVector(loaded)), Y.decodeStateVector(bytes(stateVector)));
  assert.deepStrictEqual([...loaded.share.keys()].sort(), ['body', 'fm']);
  assert.equal(loaded.store.pendingStructs, null, 'nothing left waiting for a missing struct');

  // 3. History survives (gc off): a snapshot taken before the deletions still reads the deleted text.
  assert.equal(Y.createDocFromSnapshot(loaded, earlier).getText('body').toString(), earlierBody);
  // 4. A comment anchored before Rust's edit still points at its text.
  assert.equal(resolveCommentAnchor(loaded, anchor).quotedText, quoted);
  // 5. Attribution: the diff creates structs for Rust's client only.
  const ranges = decodeUpdateRanges(bytes(diff));
  assert.deepStrictEqual([...new Set(ranges.structRanges.map((range) => range.client))], [rustClient]);
  assert.ok(ranges.deleteRanges.length > 0);
  assert.ok((Y.decodeStateVector(original).get(rustClient) ?? 0) === 0);

  // 6. Both sides typed at once: merge in both orders.
  const nodeSide = fork(doc, 1003);
  const concurrent = concurrentEdit(nodeSide);
  Y.applyUpdate(nodeSide, bytes(diff));
  Y.applyUpdate(loaded, concurrent);
  assert.deepStrictEqual(projectDoc(nodeSide), projectDoc(loaded));
  return { concurrent: b64(concurrent), merged: projectDoc(nodeSide) };
}

const request = JSON.parse(readFileSync(0, 'utf8'));
if (request.command === 'seed') {
  const { doc, workingState, tail } = seed();
  process.stdout.write(JSON.stringify({ workingState: b64(workingState), tail: tail.map(b64), projection: projectDoc(doc) }));
} else {
  process.stdout.write(JSON.stringify(check(request)));
}
