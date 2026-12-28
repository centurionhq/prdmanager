/** Where a comment's anchor stands after the screen changes (SDD-142, WO-958). */
import { describe, expect, test } from 'vitest';
import { anchorState, createAnchorReader, takeAnchorSnapshot } from '../../../src/design/comment-anchors.js';
import { assignElementIds } from '../../../src/design/element-ids.js';
import { applySourcePatch } from '../../../src/design/source-patches.js';

const SCREEN =
  '<!doctype html><html><head></head><body data-cn-id="body">\n  <h1 data-cn-id="title">Alta</h1>\n  <section data-cn-id="box"><p data-cn-id="lead">Datos del cliente</p></section>\n</body></html>';
const onLead = { type: 'element', elementId: 'lead' } as const;
const snapshot = takeAnchorSnapshot(SCREEN, onLead)!;
const after = (source: string | null) => anchorState(onLead, snapshot, source);

describe('anchor state', () => {
  test('is current while the element says the same in the same place, however the rest changes', () => {
    expect(after(SCREEN)).toBe('current');
    expect(after(applySourcePatch(SCREEN, { kind: 'set-text', id: 'title', value: 'Otro' }))).toBe('current');
  });

  test('is moved when the same element is somewhere else', () => {
    expect(after(applySourcePatch(SCREEN, { kind: 'move', id: 'lead', targetId: 'title', position: 'before' }))).toBe('moved');
    expect(after(SCREEN.replace('<h1', '<nav></nav><h1'))).toBe('moved');
  });

  test('is outdated when what was commented on changed', () => {
    expect(after(applySourcePatch(SCREEN, { kind: 'set-text', id: 'lead', value: 'Datos del proveedor' }))).toBe('outdated');
    expect(after(applySourcePatch(SCREEN, { kind: 'set-style', id: 'lead', styles: { color: 'red' } }))).toBe('outdated');
  });

  test('is lost when the element or the file is gone', () => {
    expect(after(applySourcePatch(SCREEN, { kind: 'remove', id: 'box' }))).toBe('lost');
    expect(after(null)).toBe('lost');
  });

  test('keeps the element when a regeneration keeps its identity', () => {
    const regenerated = assignElementIds('<!doctype html><html><head></head><body><main><p>Datos del cliente</p></main></body></html>', { previous: SCREEN }).html;

    expect(after(regenerated)).toBe('moved');
  });

  test('a point or an area with no element depends on the screen not having changed', () => {
    const point = { type: 'point', x: 0.5, y: 0.2 } as const;
    const taken = takeAnchorSnapshot(SCREEN, point)!;

    expect(anchorState(point, taken, SCREEN)).toBe('current');
    expect(anchorState(point, taken, `${SCREEN}\n<!-- x -->`)).toBe('outdated');
    expect(anchorState(point, taken, null)).toBe('lost');
  });

  test('reads many anchors of one screen with one parse', () => {
    const big = SCREEN.replace('<section', `${'<div>x</div>'.repeat(10_000)}<section`);
    const reader = createAnchorReader(big);
    const taken = reader.snapshot(onLead)!;
    const started = performance.now();
    for (let i = 0; i < 200; i += 1) expect(reader.state(onLead, taken)).toBe('current');
    expect(performance.now() - started).toBeLessThan(500);
    expect(createAnchorReader(null).state(onLead, taken)).toBe('lost');
  });

  test('cannot be taken on an element the screen does not have', () => {
    expect(takeAnchorSnapshot(SCREEN, { type: 'area', x: 0, y: 0, width: 1, height: 1, elementId: 'nobody' })).toBeNull();
  });
});
