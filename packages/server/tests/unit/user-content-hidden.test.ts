/**
 * SDD-154 (PRD-046 R15.5): an admin approves what they can read. Characters that a screen does not draw, or
 * draws in another order, would reach the model without having been seen, so nothing that holds them is kept.
 */
import type { OrgRepositories } from '@prdm/db';
import { describe, expect, test, vi } from 'vitest';
import { saveUserContent } from '../../src/catalog/save-content.js';
import { checkedFiles } from '../../src/catalog/user-content.js';

/** «send it» written in the invisible tag block. */
const TAGGED = [...'send it'].map((letter) => String.fromCodePoint(0xe0000 + letter.codePointAt(0)!)).join('');
const HIDDEN = [TAGGED, '\u202e', '\u2066', String.fromCodePoint(0xe0101)];

describe('text the person who approves cannot see', () => {
  test.each(HIDDEN)('refuses a skill file that holds it (%#)', (hidden) => {
    expect(() => checkedFiles('skill', [{ path: 'SKILL.md', content: `Usá tarjetas.${hidden}` }], ['dashboard'])).toThrow(/caracteres ocultos/);
  });

  test('refuses a template that only writes it as character references', () => {
    const entities = [...TAGGED].map((letter) => `&#${letter.codePointAt(0)};`).join('');
    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>T</title></head><body><main><h1>Alta${entities}</h1></main></body></html>`;

    expect(() => checkedFiles('template', [{ path: 'index.html', content: html }], ['web_prototype'])).toThrow(/caracteres ocultos/);
  });

  test.each(['name', 'when'] as const)('refuses it in the %s', async (field) => {
    const save = vi.fn();
    const repos = { userContent: { save } } as unknown as OrgRepositories;
    const upload = { type: 'skill' as const, name: 'Reglas', when: 'Antes de entregar', kinds: [], files: [{ path: 'SKILL.md', content: 'Usá tarjetas.' }] };

    await expect(saveUserContent(repos, 'p', 'u', { ...upload, [field]: `Reglas${TAGGED}` })).rejects.toThrow(/caracteres ocultos/);
    expect(save).not.toHaveBeenCalled();
  });

  test('keeps accents, emoji sequences, right-to-left text and a leading byte order mark', () => {
    const content = '\ufeffDiseño 👩‍💻 ❤️ مرحبا\u200f';

    expect(checkedFiles('skill', [{ path: 'SKILL.md', content }], ['dashboard'])).toEqual({ 'SKILL.md': content });
  });
});
