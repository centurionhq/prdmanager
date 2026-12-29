/** A document with the designs that illustrate it, as Markdown (SDD-155, WO-1065). */
import { describe, expect, test } from 'vitest';
import { exportDesignMarkdown } from '../../src/export/markdown.js';

const document = { title: 'Alta de clientes', markdown: '---\nid: FR-001\nowner: ana@example.test\n---\n\n# Alta\n\n## Flujo\n\nTexto.\n' };
const design = (over: object = {}) => ({ title: 'Pantalla de alta', kind: 'landing', sectionAnchor: 'flujo', revision: 3, files: ['index.html', 'styles.css'], ...over });

describe('markdown export (WO-1065)', () => {
  test('keeps the document’s sections and drops its front matter', () => {
    const out = exportDesignMarkdown(document, [design()]);

    expect(out).toContain('## Flujo\n\nTexto.');
    expect(out).not.toContain('owner:');
    expect(out.startsWith('# Alta')).toBe(true);
  });

  test('lists each design with its section and files', () => {
    const out = exportDesignMarkdown(document, [design(), design({ title: 'Otra', sectionAnchor: null, files: [] })]);

    expect(out).toContain('## Diseños asociados\n\n- Pantalla de alta (landing, revisión 3, sección `flujo`): `index.html`, `styles.css`\n- Otra (landing, revisión 3)\n');
  });

  test('a title cannot add structure of its own', () => {
    const out = exportDesignMarkdown(document, [design({ title: 'x\n## Falso [a](http://e) <img>', sectionAnchor: null, files: [] })]);

    expect(out).not.toContain('\n## Falso');
    expect(out).not.toContain('<img>');
    expect(out).not.toContain('[a](');
  });
});
