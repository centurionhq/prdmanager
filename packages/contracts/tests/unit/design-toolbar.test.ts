/** WO-1168 — the contracts of the floating bar: text with format, the kind of block and what the bridge says. */
import { describe, expect, test } from 'vitest';
import { DESIGN_RICH_TEXT_MAX_RUNS, designBridgeCommandSchema, designBridgeMessageSchema, designPatchSchema } from '../../src/index.js';

const rich = (runs: unknown) => designPatchSchema.safeParse({ kind: 'set-rich-text', id: 'lead', runs }).success;
const SESSION = 's'.repeat(32);

describe('set-rich-text', () => {
  test('is a closed list of stretches of text with their format', () => {
    const operation = {
      kind: 'set-rich-text',
      id: 'lead',
      runs: [{ text: 'Datos <b> & ' }, { text: 'del cliente', bold: true, italic: true, underline: true, color: 'var(--accent)', href: 'detalle.html' }, { text: '\nfin', href: '#fin' }],
    };

    expect(designPatchSchema.parse(operation)).toEqual(operation);
  });

  test.each([
    ['HTML of its own', [{ text: 'x', html: '<b>x</b>' }]],
    ['a color that fetches', [{ text: 'x', color: 'url(//evil.example)' }]],
    ['a color with two declarations', [{ text: 'x', color: 'red; position: fixed' }]],
    ['an outside address', [{ text: 'x', href: 'https://evil.example' }]],
    ['a script address', [{ text: 'x', href: 'javascript:alert(1)' }]],
    ['a rooted address', [{ text: 'x', href: '//evil.example' }]],
    ['no runs', []],
    ['an empty run', [{ text: '' }]],
    ['a NUL', [{ text: 'a\0' }]],
    ['too many runs', Array.from({ length: DESIGN_RICH_TEXT_MAX_RUNS + 1 }, () => ({ text: 'x' }))],
    ['too much text in all', [{ text: 'x'.repeat(60_000) }, { text: 'x'.repeat(60_000) }]],
  ])('refuses %s', (_name, runs) => {
    expect(rich(runs)).toBe(false);
  });
});

describe('set-block', () => {
  test.each(['p', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol'])('turns a block into %s', (block) => {
    expect(designPatchSchema.safeParse({ kind: 'set-block', id: 'a', block }).success).toBe(true);
  });

  test.each(['div', 'script', 'h5', 'li', 'P'])('refuses %s', (block) => {
    expect(designPatchSchema.safeParse({ kind: 'set-block', id: 'a', block }).success).toBe(false);
  });
});

describe('the bridge of the floating bar', () => {
  test.each([
    { type: 'range', session: SESSION, elementId: 'lead', start: 0, end: 4, marks: { bold: true, italic: false, underline: false, color: 'rgb(1, 2, 3)' }, rich: true },
    { type: 'range', session: SESSION, elementId: 'lead', start: 2, end: 2, marks: { bold: false, italic: false, underline: false, color: null }, rich: false },
    { type: 'shortcut', session: SESSION, elementId: 'lead', shortcut: 'bold' },
    { type: 'shortcut', session: SESSION, elementId: 'lead', shortcut: 'toolbar' },
  ])('reports $type', (message) => {
    expect(designBridgeMessageSchema.parse(message)).toEqual(message);
  });

  test.each([
    { type: 'range', session: SESSION, elementId: 'lead', start: 4, end: 1, marks: { bold: true, italic: false, underline: false, color: null }, rich: true },
    { type: 'range', session: SESSION, elementId: 'lead', start: -1, end: 1, marks: { bold: true, italic: false, underline: false, color: null }, rich: true },
    { type: 'range', session: SESSION, elementId: 'lead', start: 0, end: 100_001, marks: { bold: true, italic: false, underline: false, color: null }, rich: true },
    { type: 'shortcut', session: SESSION, elementId: 'lead', shortcut: 'delete' },
  ])('refuses the report %#', (message) => {
    expect(designBridgeMessageSchema.safeParse(message).success).toBe(false);
  });

  test('previews text with format, and is told what is locked', () => {
    for (const command of [
      { type: 'preview', elementId: 'lead', runs: [{ text: 'x', bold: true }] },
      { type: 'locked', elementIds: ['lead', 'title'] },
      { type: 'locked', elementIds: [] },
    ]) {
      expect(designBridgeCommandSchema.parse(command)).toEqual(command);
    }
    expect(designBridgeCommandSchema.safeParse({ type: 'preview', elementId: 'lead', runs: [{ text: 'x', html: '<b>' }] }).success).toBe(false);
    expect(designBridgeCommandSchema.safeParse({ type: 'locked', elementIds: Array.from({ length: 201 }, (_, index) => `e${index}`) }).success).toBe(false);
  });
});
