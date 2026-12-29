/**
 * WO-938 (SDD-141 F2-21): Centurion's design system is generated from the app's tokens and fails here when it
 * drifts from them (PRD-046 R10.1).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { APP_TOKENS, renderCenturionTokens, SYSTEM_TOKENS } from '../../scripts/generate-centurion-system.mjs';
import { CONTENT_ROOT, loadDesignSystems, loadSkillCatalog } from '../../src/catalog.js';

const defined = (css: string) => new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]!));
const used = (text: string) => new Set([...text.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!));

describe('the Centurion design system', () => {
  test('its committed tokens are what the generator writes from the app’s tokens', async () => {
    const committed = await readFile(SYSTEM_TOKENS, 'utf8');

    expect(committed, 'run: node packages/design-content/scripts/generate-centurion-system.mjs').toBe(renderCenturionTokens(await readFile(APP_TOKENS, 'utf8')));
    expect(SYSTEM_TOKENS).toBe(join(CONTENT_ROOT, 'systems/centurion/tokens.css'));
  });

  test('loads with rules and sample components', async () => {
    const [centurion] = await loadDesignSystems();

    expect(centurion).toMatchObject({ id: 'centurion', name: 'Centurion' });
    expect(centurion!.components.map((component) => component.name)).toEqual(['button', 'data-table', 'page-header', 'panel', 'status-badge', 'text-field']);
  });

  test('defines every token that its components and every skill seed use', async () => {
    const [centurion] = await loadDesignSystems();
    const { offered } = await loadSkillCatalog();
    const sources = [...centurion!.components.map((c) => [c.name, c.markup]), ...offered.map((skill) => [skill.id, skill.files.get('seed.html')!])];
    const tokens = defined(centurion!.tokens);

    expect(sources.flatMap(([name, text]) => [...used(text!)].filter((token) => !tokens.has(token)).map((token) => `${name}: ${token}`))).toEqual([]);
  });
});
