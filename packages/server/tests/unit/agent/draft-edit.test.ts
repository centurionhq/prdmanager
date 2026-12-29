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

describe('applyDraftEdit, a whole section', () => {
  const LONG = '## Problema\n\nAlgo lento.\n\n## Alcance\n\nIntro.\n\n### R1\n\n- [ ] uno\n\n## Métrica\n\nNada.\n';

  test('replaces a section, its subsections included, without quoting it, and records what it replaced', () => {
    const ydoc = doc(LONG);

    const { texts } = applyDraftEdit(ydoc, [{ section: '## Alcance', replacement: '## Alcance\n\nOtro.' }], {}, 'PRD');

    expect(body(ydoc)).toBe('## Problema\n\nAlgo lento.\n\n## Alcance\n\nOtro.\n\n## Métrica\n\nNada.\n');
    expect(texts.map((text) => [text.textBefore, text.textAfter])).toEqual([['## Alcance\n\nIntro.\n\n### R1\n\n- [ ] uno', '## Alcance\n\nOtro.']]);
  });

  test('an empty replacement deletes the section and its heading', () => {
    const ydoc = doc(LONG);

    applyDraftEdit(ydoc, [{ section: '## Alcance', replacement: '' }], {}, 'PRD');

    expect(body(ydoc)).toBe('## Problema\n\nAlgo lento.\n\n## Métrica\n\nNada.\n');
  });

  test('refuses a heading that is not there, or is there twice without saying which', () => {
    const ydoc = doc('## A\n\nuno\n\n## A\n\ndos\n');

    expect(() => applyDraftEdit(ydoc, [{ section: '## B', replacement: '' }], {}, 'PRD')).toThrow(/## A/);
    expect(() => applyDraftEdit(ydoc, [{ section: '## A', replacement: '' }], {}, 'PRD')).toThrow(/more than once/);
    applyDraftEdit(ydoc, [{ section: '## A', occurrence: 1, replacement: '' }], {}, 'PRD');
    expect(body(ydoc)).toBe('## A\n\nuno\n\n');
  });

  test('a quoted heading cannot slip a second version on top of a section that already has content', () => {
    const ydoc = doc(LONG);

    for (const heading of ['## Problema', '## Alcance']) {
      expect(() => applyDraftEdit(ydoc, [{ expectedText: heading, replacement: `${heading}\n\nOtra redacción.` }], {}, 'PRD')).toThrow(/already has content[\s\S]*section/);
    }
    expect(body(ydoc)).toBe(LONG);
  });

  test.each(['- [ ]', '-', '1.', '<!-- escribí acá -->'])('a section holding only the template’s placeholder %j counts as empty', (placeholder) => {
    const ydoc = doc(`## Tareas\n\n${placeholder}\n`);

    applyDraftEdit(ydoc, [{ expectedText: '## Tareas', replacement: '## Tareas\n\n- [ ] Avisar' }], {}, 'SDD');

    expect(body(ydoc)).toContain('- [ ] Avisar');
  });

  test('a heading may still be filled when empty, renamed, or preceded by new content', () => {
    const ydoc = doc('## Problema\n\n## Alcance\n\nIntro.\n');

    applyDraftEdit(ydoc, [{ expectedText: '## Problema', replacement: '## Problema\n\nLento.' }], {}, 'PRD');
    applyDraftEdit(ydoc, [{ expectedText: '## Alcance', replacement: '## Nueva\n\nx\n\n## Alcance' }], {}, 'PRD');
    applyDraftEdit(ydoc, [{ expectedText: '## Alcance', replacement: '## Qué entra' }], {}, 'PRD');

    expect(body(ydoc)).toBe('## Problema\n\nLento.\n\n## Nueva\n\nx\n\n## Qué entra\n\nIntro.\n');
  });
});
