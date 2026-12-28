import * as Y from 'yjs';

/**
 * The update made by `mutate` alone, or `null` if it changed nothing.
 *
 * Never `Y.encodeStateAsUpdate(doc, stateVectorBefore)`: a state vector only filters inserted structs, so
 * that update carries the document's whole delete set, and every past deletion would be attributed to
 * whoever writes next.
 */
export function captureUpdate(doc: Y.Doc, mutate: () => void): Uint8Array | null {
  const updates: Uint8Array[] = [];
  const collect = (update: Uint8Array): void => void updates.push(update);
  doc.on('update', collect);
  try {
    mutate();
  } finally {
    doc.off('update', collect);
  }
  return updates.length === 0 ? null : Y.mergeUpdates(updates);
}
