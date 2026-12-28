/** WO-913 — where in the document each change of the agent can be pointed at. */
import { describe, expect, it } from 'vitest';
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import { locateEdits } from '../../src/routes/construir/section-edits.js';
import { splitSections } from '../../src/routes/construir/sections.js';

const SECTIONS = splitSections('## Problema\n\nNadie se entera del atraso.\n\n## Costo estimado\n\nDos iteraciones.\n');
const edit = (id: string, before: string, after: string, undone = false): ConstruirDocumentEdit => ({ id, docId: 'BC-014', summary: id, before, after, undone });
const located = (...edits: ConstruirDocumentEdit[]) => {
  const { bySection, rest } = locateEdits(SECTIONS, edits);
  return { sections: SECTIONS.map((section) => bySection.get(section)?.map((found) => found.id) ?? []), rest: rest.map((found) => found.id) };
};

describe('locateEdits', () => {
  it('points at every section a call wrote in', () => {
    const both = edit('both', '## Problema\n## Costo estimado', '## Problema\n\nNadie se entera del atraso.\n## Costo estimado\n\nDos iteraciones.');
    expect(located(both)).toEqual({ sections: [['both'], ['both']], rest: [] });
  });

  it('points at a phrase replaced inside a line', () => {
    expect(located(edit('phrase', 'Una iteración', 'Dos iteraciones'))).toEqual({ sections: [[], ['phrase']], rest: [] });
  });

  it('keeps apart what has no place: deletions, fields and text no longer there', () => {
    expect(located(edit('gone', 'Sobraba.', ''), edit('field', 'tags: []', 'tags: ["a"]'), edit('rewritten', 'x', 'Ya no está.'))).toEqual({
      sections: [[], []],
      rest: ['gone', 'field', 'rewritten'],
    });
  });

  it('forgets what was undone', () => {
    expect(located(edit('undone', 'x', 'Dos iteraciones.', true))).toEqual({ sections: [[], []], rest: [] });
  });
});

describe('locateEdits — lines that say nothing about their place', () => {
  const sections = splitSections('## A\n\n- API\n- API de pagos y cobros\n\n## B\n\n- API\n');
  const at = (after: string) => {
    const { bySection, rest } = locateEdits(sections, [{ id: 'e', docId: 'BC-014', summary: 's', before: '', after, undone: false }]);
    return { marked: sections.filter((section) => bySection.has(section)).map((section) => section.title), rest: rest.length };
  };

  it('does not mark by a line that several sections hold', () => {
    expect(at('- API')).toEqual({ marked: [], rest: 1 });
  });

  it('does not take a short line inside a longer one', () => {
    expect(at('pagos')).toEqual({ marked: [], rest: 1 });
  });
});
