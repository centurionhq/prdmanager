import { describe, expect, test } from 'vitest';
import { DESIGN_BRIDGE_DELTA_MAX, DESIGN_BRIDGE_HEIGHT_MAX, DESIGN_BRIDGE_RECTS_MAX, DESIGN_PREVIEW_STYLE_PROPERTIES, designBridgeCommandSchema, designBridgeMessageSchema } from '../../src/index.js';

const SESSION = 's'.repeat(32);
const command = (value: unknown) => designBridgeCommandSchema.safeParse(value).success;

describe('bridge commands for editing live (SDD-161, WO-1143)', () => {
  test.each([
    { type: 'preview', elementId: 'title', text: 'a < b & c' },
    { type: 'preview', elementId: 'title', styles: { color: 'var(--accent)', 'font-size': 'calc(1rem + 2px)', 'margin-top': '' } },
    { type: 'preview', elementId: 'photo', attributes: { alt: 'Un gato', title: null } },
    { type: 'revert', elementId: 'title' },
    { type: 'revert', elementId: null },
    { type: 'inspect', elementId: 'title' },
    { type: 'select', elementId: 'title' },
  ])('accepts %j', (value) => {
    expect(designBridgeCommandSchema.parse(value)).toEqual(value);
  });

  test.each([
    { behavior: 'url(x)' },
    { position: 'fixed' },
    { '--accent': 'red' },
    { color: 'url(https://evil.example/a)' },
    { color: 'u\\72l(//evil.example)' },
    { color: 'red; position: fixed' },
    { color: '</style><script>1</script>' },
    { 'background-color': 'image-set("a.png" 1x)' },
    { color: 'x'.repeat(2001) },
  ])('refuses the style %j', (styles) => {
    expect(command({ type: 'preview', elementId: 'a', styles })).toBe(false);
  });

  test.each([
    { onclick: 'alert(1)' },
    { href: 'x.html' },
    { style: 'color: red' },
    { src: 'a.png' },
    { alt: '<img src=x onerror=1>' },
    { title: 'url(//evil.example)' },
  ])('refuses the attribute %j', (attributes) => {
    expect(command({ type: 'preview', elementId: 'a', attributes })).toBe(false);
  });

  test.each([
    { type: 'preview', elementId: 'a' },
    { type: 'preview', elementId: 'a', html: '<b>x</b>' },
    { type: 'preview', elementId: 'a', text: 'x'.repeat(100_001) },
    { type: 'inspect', elementId: null },
    { type: 'select', elementId: 'a"] *' },
  ])('refuses the command %#', (value) => {
    expect(command(value)).toBe(false);
  });

  const inspected = {
    type: 'inspected',
    session: SESSION,
    elementId: 'title',
    tag: 'h1',
    text: 'Alta',
    styles: { color: 'rgb(0, 0, 0)', 'font-family': '"Inter", sans-serif' },
    attributes: { title: 'Alta' },
    ancestors: [{ tag: 'body', elementId: 'cuerpo' }, { tag: 'main', elementId: null }],
  };

  test('what the frame reports about an element is bounded and of the closed list', () => {
    expect(designBridgeMessageSchema.parse(inspected)).toEqual(inspected);
    expect(DESIGN_PREVIEW_STYLE_PROPERTIES).toContain('color');
  });

  test.each([
    { styles: { position: 'fixed' } },
    { styles: { color: 'x'.repeat(2001) } },
    { attributes: { onclick: 'x' } },
    { ancestors: Array.from({ length: 33 }, () => ({ tag: 'div', elementId: null })) },
    { text: 'x'.repeat(2001) },
    { html: '<b></b>' },
  ])('refuses a report with %#', (change) => {
    expect(designBridgeMessageSchema.safeParse({ ...inspected, ...change }).success).toBe(false);
  });
});

/** WO-1123 (SDD-160, ADR-016 D3): gestures, content height and element boxes, closed and bounded. */
const session = SESSION;
const wheel = { type: 'wheel', session, dx: 0, dy: -100, x: 10, y: 20, ctrl: true, meta: false, shift: false };
const rect = { elementId: 'cn-1', x: -5, y: 10.5, width: 100, height: 20 };

describe('view gestures', () => {
  test('accepts wheel, space, escape, height and rects', () => {
    for (const message of [
      wheel,
      { type: 'space', session, down: true },
      { type: 'escape', session },
      { type: 'height', session, height: 2400 },
      { type: 'rects', session, rects: [rect] },
    ]) {
      expect(designBridgeMessageSchema.parse(message)).toEqual(message);
    }
  });

  test.each([
    ['a delta past the bound', { ...wheel, dy: DESIGN_BRIDGE_DELTA_MAX + 1 }],
    ['an infinite delta', { ...wheel, dx: Number.POSITIVE_INFINITY }],
    ['a delta that is not a number', { ...wheel, dx: Number.NaN }],
    ['a point far outside any frame', { ...wheel, x: 1e9 }],
    ['an extra field', { ...wheel, run: 'save' }],
    ['a missing modifier', { type: 'wheel', session, dx: 0, dy: 1, x: 0, y: 0 }],
    ['space without saying which way', { type: 'space', session }],
    ['escape with a payload', { type: 'escape', session, then: 'x' }],
    ['a zero height', { type: 'height', session, height: 0 }],
    ['a height past the bound', { type: 'height', session, height: DESIGN_BRIDGE_HEIGHT_MAX + 1 }],
    ['a fractional height', { type: 'height', session, height: 10.5 }],
    ['too many rects', { type: 'rects', session, rects: Array.from({ length: DESIGN_BRIDGE_RECTS_MAX + 1 }, () => rect) }],
    ['a rect with a negative size', { type: 'rects', session, rects: [{ ...rect, width: -1 }] }],
    ['a rect with an extra field', { type: 'rects', session, rects: [{ ...rect, text: 'x' }] }],
  ])('rejects %s', (_name, message) => {
    expect(designBridgeMessageSchema.safeParse(message).success).toBe(false);
  });
});

describe('measure command', () => {
  test('asks for the boxes of a bounded list of element ids', () => {
    expect(designBridgeCommandSchema.safeParse({ type: 'measure', elementIds: ['cn-1', 'cn-2'] }).success).toBe(true);
    expect(designBridgeCommandSchema.safeParse({ type: 'measure', elementIds: Array.from({ length: DESIGN_BRIDGE_RECTS_MAX + 1 }, () => 'a') }).success).toBe(false);
    expect(designBridgeCommandSchema.safeParse({ type: 'measure', elementIds: ['a"] *'] }).success).toBe(false);
    expect(designBridgeCommandSchema.safeParse({ type: 'measure', elementIds: [], html: 'x' }).success).toBe(false);
  });
});
