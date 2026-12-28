/**
 * WO-981 (SDD-144 H-12): the deterministic design linter, ported from the upstream project's anti-slop
 * linter, its P0 findings going back to the model at most twice.
 */
import { describe, expect, test } from 'vitest';
import { colorsIn, lintDesign, MAX_DESIGN_CORRECTIONS, renderFindingsForModel, reviewDesign, type DesignLintOptions } from '../../src/design/lint.js';

const page = (body: string, css = '') => ({ path: 'index.html', content: `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>` });
const ids = (body: string, css = '', options?: DesignLintOptions) => lintDesign([page(body, css)], options).map((finding) => finding.id);
const SYSTEM = { allowedColors: colorsIn(':root { --ink: #17191C; --paper: #E9ECEB; --accent: #1F4FA0; --white: #FFF }') };

describe('lintDesign: the upstream tropes', () => {
  test.each([
    ['purple-gradient', '.hero { background: linear-gradient(90deg, #8b5cf6, #ec4899) }'],
    ['purple-gradient', '.hero { background: linear-gradient(to right, purple, pink) }'],
    ['trust-gradient', '.hero { background: linear-gradient(90deg, rgb(0 0 0), #3b82f6, #06b6d4) }'],
    ['trust-gradient', '.hero { background: radial-gradient(circle, blue, cyan) }'],
    ['ai-default-indigo', '.cta { background: #6366F1 }'],
    ['left-accent-card', '.card { border-left: 4px solid var(--accent); border-radius: 8px }'],
  ])('reports %s from the styles', (id, css) => {
    expect(ids('<p>Hola</p>', css)).toContain(id);
  });

  test.each([
    ['emoji-icon', '<h2>🚀 Lanzar</h2>'],
    ['emoji-icon', '<button type="button">✅ Guardar</button>'],
    ['emoji-icon', '<span class="feature-icon">⚡</span>'],
    ['filler-copy', '<p>Lorem ipsum dolor sit amet</p>'],
    ['filler-copy', '<p>Texto de ejemplo para la sección</p>'],
    ['filler-copy', '<h3>Feature One</h3>'],
    ['invented-metric', '<p>10× faster than before</p>'],
    ['invented-metric', '<p>99,9% de disponibilidad garantizada</p>'],
    ['invented-metric', '<p>Entregá 10 veces más rápido</p>'],
  ])('reports %s from the markup as P0', (id, body) => {
    expect(lintDesign([page(body)])).toEqual([expect.objectContaining({ id, severity: 'P0', path: 'index.html' })]);
  });

  test('leaves emoji in running prose, and anything inside a comment, alone', () => {
    expect(ids('<p>Nos vemos 👋</p><!-- <h2>🚀</h2> lorem ipsum -->')).toEqual([]);
  });

  test('a clean design has no findings', () => {
    const css = ':root { --accent: #1F4FA0 } .card { border: 1px solid var(--accent); border-radius: 4px; box-shadow: 0 1px 2px rgba(23, 25, 28, 0.2) }';
    expect(lintDesign([page('<h1>Órdenes pendientes</h1><p>Tres órdenes esperan revisión.</p>', css)], SYSTEM)).toEqual([]);
  });

  test('uppercase needs tracking, and placeholder image CDNs are flagged, both as advice', () => {
    const findings = lintDesign([page('<img src="https://picsum.photos/200" alt="">', '.eyebrow { text-transform: uppercase }')]);

    expect(findings.map((f) => [f.id, f.severity])).toEqual([
      ['all-caps-no-tracking', 'P1'],
      ['external-image', 'P1'],
    ]);
    expect(ids('', '.eyebrow { text-transform: uppercase; letter-spacing: 0.08em }')).toEqual([]);
  });

  test('checks a stylesheet and an inline style like a style block', () => {
    const findings = lintDesign([
      { path: 'styles.css', content: '.a { background: linear-gradient(#a855f7, #fff) }' },
      page('<div style="border-left: 3px solid red; border-radius: 6px">x</div>'),
    ]);

    expect(findings.map((f) => [f.path, f.id])).toEqual([
      ['styles.css', 'purple-gradient'],
      ['index.html', 'left-accent-card'],
    ]);
  });
});

describe('lintDesign: color outside the design system', () => {
  test.each([
    ['a rule', '.a { color: #ff0000 }'],
    ['a token block', ':root { --accent: #ff0000 }'],
    ['rgb notation', '.a { color: rgb(255, 0, 0) }'],
    ['hsl notation', '.a { color: hsl(0 100% 50%) }'],
  ])('a color the system does not define, in %s, is P0', (_name, css) => {
    expect(lintDesign([page('', css)], SYSTEM)).toEqual([expect.objectContaining({ id: 'color-outside-tokens', severity: 'P0' })]);
  });

  test('a system color written by hand instead of through its token is advice', () => {
    expect(lintDesign([page('', '.a { color: rgb(31, 79, 160) }')], SYSTEM)).toEqual([expect.objectContaining({ id: 'raw-color', severity: 'P1' })]);
  });

  test('the colors of the system are not tropes, even when they are indigo', () => {
    const indigo = { allowedColors: colorsIn('#6366f1') };

    expect(ids('', ':root { --accent: #6366F1 } a { color: var(--accent) }', indigo)).toEqual([]);
  });

  test('without a design system, only many hand-written colors are reported', () => {
    const rules = (count: number) => Array.from({ length: count }, (_, i) => `.c${i} { color: #10${i + 10}20 }`).join('');

    expect(ids('', rules(12))).toEqual([]);
    expect(ids('', rules(13))).toEqual(['raw-color']);
  });

  test('a link or an id that looks like a hex color is not a color', () => {
    expect(ids('<a href="#add">Agregar</a>', '#bad { margin: 0 }', SYSTEM)).toEqual([]);
  });
});

test('runs in linear time on hostile input', () => {
  const hostile = ['<!--', '<style', 'linear-gradient(', '{', '<h1 ', 'style="', 'rgb('].map((unit) => ({ path: 'index.html', content: unit.repeat(200_000 / unit.length) }));
  const started = performance.now();

  lintDesign([...hostile, page('', '.a'.repeat(100_000))], SYSTEM);

  expect(performance.now() - started).toBeLessThan(5_000);
});

describe('what goes back to the model', () => {
  const p0 = lintDesign([page('<h2>🚀 Ya</h2>', '.e { text-transform: uppercase }')]);
  const advisory = lintDesign([page('', '.e { text-transform: uppercase }')]);

  test('lists every finding, P0 first, with its fix', () => {
    const text = renderFindingsForModel(p0);

    expect(text.indexOf('[P0] emoji-icon')).toBeGreaterThan(-1);
    expect(text.indexOf('[P1] all-caps-no-tracking')).toBeGreaterThan(text.indexOf('[P0]'));
    expect(text).toContain('Fix:');
    expect(renderFindingsForModel([])).toBe('');
  });

  test('asks for a correction while there are P0 findings, at most twice', () => {
    expect(MAX_DESIGN_CORRECTIONS).toBe(2);
    expect(reviewDesign(p0, 0)).toEqual({ action: 'correct', message: renderFindingsForModel(p0) });
    expect(reviewDesign(p0, 1).action).toBe('correct');
    expect(reviewDesign(p0, 2)).toEqual({ action: 'deliver', remaining: p0 });
  });

  test('advice alone never costs a correction', () => {
    expect(reviewDesign(advisory, 0)).toEqual({ action: 'deliver', remaining: advisory });
  });
});

describe('every scan stays linear on hostile input (SDD-159 H1)', () => {
  test.each([
    ['a tag name cut at every hyphen that never closes', `<a${'-a'.repeat(100_000)}`],
    ['hyphenated tags, one after another', `<a${'-a'.repeat(50_000)} <b${'-b'.repeat(50_000)}`],
  ])('%s', (_name, content) => {
    const started = performance.now();

    lintDesign([{ path: 'index.html', content }]);

    expect(performance.now() - started).toBeLessThan(500);
  });

  test('a hyphenated element with an emoji is still read whole', () => {
    const findings = lintDesign([{ path: 'index.html', content: '<my-icon>🚀</my-icon>' }]);

    expect(findings.map((finding) => finding.id)).toEqual([]);
    expect(lintDesign([{ path: 'index.html', content: '<span class="icon">🚀</span>' }]).map((finding) => finding.id)).toEqual(['emoji-icon']);
  });
});
