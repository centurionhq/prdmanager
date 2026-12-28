import { describe, expect, test } from 'vitest';
import { DESIGN_PREVIEW_STYLE_PROPERTIES, designBridgeCommandSchema, designBridgeMessageSchema } from '../../src/index.js';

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
