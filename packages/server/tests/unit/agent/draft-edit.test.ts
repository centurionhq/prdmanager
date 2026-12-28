/** WO-905 — the compare-and-swap of `edit_draft`: all or nothing, and it shows the current text on failure. */
import { BODY_ROOT, createDocumentYDoc, FRONTMATTER_ROOT } from '@prdm/collab';
import { describe, expect, test } from 'vitest';
import { applyDraftEdit } from '../../../src/agent/construir/draft-edit.js';

function doc(body: string) {
  const ydoc = createDocumentYDoc();
  ydoc.getText(BODY_ROOT).insert(0, body);
  ydoc.getMap(FRONTMATTER_ROOT).set('status', 'draft');
  return ydoc;
}
const body = (ydoc: ReturnType<typeof doc>) => ydoc.getText(BODY_ROOT).toString();
const BODY = '## Problema\n\nAlgo lento.\n\n## Solución\n\nPor definir.\n';

describe('applyDraftEdit', () => {
  test('several edits are applied together and each records what it replaced', () => {
    const ydoc = doc(BODY);

    const { texts, fields } = applyDraftEdit(ydoc, [{ expectedText: 'Por definir.', replacement: 'Un asistente.' }, { expectedText: 'Algo lento.', replacement: 'El alta tarda.' }], { set: { tags: ['alta'] } }, 'PRD');

    expect(body(ydoc)).toBe('## Problema\n\nEl alta tarda.\n\n## Solución\n\nUn asistente.\n');
    expect(texts.map((text) => [text.textBefore, text.textAfter])).toEqual([['Algo lento.', 'El alta tarda.'], ['Por definir.', 'Un asistente.']]);
    expect(fields).toEqual({ tags: { after: ['alta'] } });
  });

  test('one quote that no longer matches writes nothing and returns the section as it reads', () => {
    const ydoc = doc(BODY);

    expect(() => applyDraftEdit(ydoc, [{ expectedText: 'Algo lento.', replacement: 'x' }, { expectedText: '## Solución\n\nUn texto viejo.', replacement: 'y' }], {}, 'PRD')).toThrow(/nothing was written[\s\S]*Por definir/);
    expect(body(ydoc)).toBe(BODY);
  });

  test.each([
    ['status', { set: { status: 'approved' } }],
    ['title', { set: { title: 'Otro' } }],
    ['closing fields', { set: { closed_by: 'x' } }],
    ['removing the status', { unset: ['status'] }],
  ])('refuses lifecycle fields: %s', (_name, changes) => {
    const ydoc = doc(BODY);

    expect(() => applyDraftEdit(ydoc, [{ expectedText: 'Algo lento.', replacement: 'x' }], changes, 'PRD')).toThrow(/cannot/);
    expect(body(ydoc)).toBe(BODY);
  });

  test('refuses blank, ambiguous and overlapping quotes', () => {
    const ydoc = doc('uno dos uno');

    expect(() => applyDraftEdit(ydoc, [{ expectedText: ' ', replacement: 'x' }], {}, 'PRD')).toThrow(/visible/);
    expect(() => applyDraftEdit(ydoc, [{ expectedText: 'uno', replacement: 'x' }], {}, 'PRD')).toThrow(/more than once/);
    expect(() => applyDraftEdit(ydoc, [{ expectedText: 'uno dos', replacement: 'x' }, { expectedText: 'dos', replacement: 'y' }], {}, 'PRD')).toThrow(/overlapping/);
    expect(body(ydoc)).toBe('uno dos uno');
  });

  test.each([
    ['PRD', { set: { justified_by: ['FB-001'] } }],
    ['PRD', { set: { implements: ['MRD-001'] } }],
    ['PRD', { set: { impacts_paths: ['src/**'] } }],
    ['PRD', { set: { review_needed: ['x'] } }],
    ['PRD', { unset: ['justified_by'] }],
    ['BC', { set: { justified_by: ['FB-001'] } }],
    ['BC', { set: { evolves_from: ['BC-001'] } }],
    ['SDD', { set: { tags: ['x'] } }],
  ])('a %s does not let the agent change %j', (kind, changes) => {
    const ydoc = doc(BODY);

    expect(() => applyDraftEdit(ydoc, [], changes, kind)).toThrow(/cannot be changed/);
    expect(ydoc.getMap(FRONTMATTER_ROOT).toJSON()).toEqual({ status: 'draft' });
  });

  test.each([
    ['PRD', 'evolves_from'],
    ['PRD', 'tags'],
    ['BC', 'tags'],
  ])('a %s lets the agent set %s', (kind, field) => {
    expect(applyDraftEdit(doc(BODY), [], { set: { [field]: ['PRD-001'] } }, kind).fields).toEqual({ [field]: { after: ['PRD-001'] } });
  });
});
