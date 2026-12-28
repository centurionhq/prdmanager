/** WO-1005: a copied system becomes one in the format a project's systems have, and nothing unsafe with it. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { designSystemDocumentSchema, isTokenValue } from '@prdm/contracts';
import { convertSystem, renderShippedDocument } from '../../src/convert.js';
import { CONTENT_ROOT, loadDesignSystems } from '../../src/catalog.js';

const design = `# Fixture

> Category: Modern & Minimal

## 3. Color
Primary.

## 8. Voice & Brand
- Be brief. See [the site](https://evil.example/x) <script>alert(1)</script>

## 9. Anti-patterns
None.
`;

const tokensCss = `/* c */
:root { --bg: #fff; --font-body: Inter, sans-serif; --space-2: 8px; --radius-sm: 4px; --elev-raised: 0 1px 2px #000;
  --hero: url(https://evil.example/a.png); --motion-fast: 150ms; --accent: #111 }
@media (max-width: 700px) { :root { --space-2: 2px; } }
@media (prefers-color-scheme: dark) { :root { --bg: #000; } }`;

describe('convertSystem', () => {
  const { document, omitted } = convertSystem({
    name: 'Fixture',
    design,
    rules: 'Use it. https://evil.example <img src="x">',
    tokensCss,
    components: { 'button.html': '<!-- Actions -->\n<button>Go</button>\n' },
  });

  test('groups the tokens, keeps dark apart and reports what it left out', () => {
    expect(document.tokens).toEqual({
      color: { light: { '--bg': '#fff', '--accent': '#111' }, dark: { '--bg': '#000' } },
      typography: { '--font-body': 'Inter, sans-serif' },
      spacing: { '--space-2': '8px' },
      radius: { '--radius-sm': '4px' },
      shadow: { '--elev-raised': '0 1px 2px #000' },
    });
    expect(omitted).toEqual(['--hero', '--motion-fast']);
  });

  test('takes category, voice and components, with no address or script left', () => {
    expect(document).toMatchObject({ category: 'Modern & Minimal', voice: '- Be brief. See the site', rules: 'Use it.', imageRules: '' });
    expect(document.components).toEqual([{ name: 'button', description: 'Actions', markup: '<button>Go</button>\n' }]);
  });
});

describe('the converted systems the package ships', () => {
  test('each has its document, up to date, valid, and free of addresses, scripts and foreign tokens', async () => {
    const systems = await loadDesignSystems();
    expect(systems.length).toBe(12);
    for (const { id } of systems) {
      const committed = await readFile(join(CONTENT_ROOT, 'systems', id, 'document.json'), 'utf8');
      expect(committed, `run: node packages/design-content/scripts/convert-system.mjs (${id})`).toBe((await renderShippedDocument(id)).text);
      const parsed = designSystemDocumentSchema.parse(JSON.parse(committed));
      expect(committed, id).not.toMatch(/https?:|<script|javascript:|url\(|@import|\son[a-z]+=/i);
      expect(Object.keys(parsed.tokens.color.light).length, id).toBeGreaterThan(5);
      expect(Object.values(parsed.tokens.radius).every((value) => isTokenValue('radius', value))).toBe(true);
    }
  });
});
