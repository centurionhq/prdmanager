/** WO-914 — the sections of a document body, as the person explores and rewrites them. */
import { describe, expect, it } from 'vitest';
import { replaceSection, splitSections } from '../../src/routes/construir/sections.js';

const BODY = '## Problema\n\nNadie se entera.\n\n```md\n## no es un título\n```\n\n## Costo estimado\n\nUna iteración.\n';

describe('splitSections', () => {
  it('cuts at each second-level heading and ignores the ones inside code', () => {
    expect(splitSections(BODY).map((section) => [section.heading, section.title, section.content])).toEqual([
      ['## Problema', 'Problema', 'Nadie se entera.\n\n```md\n## no es un título\n```'],
      ['## Costo estimado', 'Costo estimado', 'Una iteración.'],
    ]);
  });

  it('has none without headings', () => {
    expect(splitSections('Suelto.')).toEqual([]);
  });

  it('tells apart two sections with the same heading', () => {
    expect(splitSections('## A\n\nuno\n## A\n\ndos').map((section) => section.occurrence)).toEqual([0, 1]);
  });
});

describe('replaceSection', () => {
  const target = splitSections(BODY)[1]!;

  it('gives the range to rewrite, leaving the rest alone', () => {
    const edit = replaceSection(BODY, target, 'Dos iteraciones.')!;
    expect(BODY.slice(0, edit.from) + edit.insert + BODY.slice(edit.to)).toBe(BODY.replace('Una iteración.', 'Dos iteraciones.'));
  });

  it('finds it again when something else changed above', () => {
    const moved = `Antes.\n\n${BODY}`;
    const edit = replaceSection(moved, target, 'Dos.')!;
    expect(moved.slice(0, edit.from) + edit.insert + moved.slice(edit.to)).toBe(moved.replace('Una iteración.', 'Dos.'));
  });

  it('refuses when that section changed since it was opened', () => {
    expect(replaceSection(BODY.replace('Una iteración.', 'Otra cosa.'), target, 'Mío.')).toBeNull();
    expect(replaceSection('## Problema\n\nx', target, 'Mío.')).toBeNull();
  });

  it('writes into an empty section without eating the next heading', () => {
    const body = '## A\n\n## B\n\nb';
    const edit = replaceSection(body, splitSections(body)[0]!, 'texto')!;
    expect(body.slice(0, edit.from) + edit.insert + body.slice(edit.to)).toBe('## A\n\ntexto\n\n## B\n\nb');
  });
});
