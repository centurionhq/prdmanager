/**
 * The bridge Centurion serves with a screen (ADR-013 D4/D8, WO-927): the only script that runs there, put in
 * before anything of the design, and a closed protocol. How it behaves in a browser is
 * `tests/e2e/design-hostile.spec.ts`.
 */
import { designBridgeCommandSchema, designBridgeInitSchema, designBridgeMessageSchema } from '@prdm/contracts';
import { describe, expect, test } from 'vitest';
import { withBridge } from '../../src/preview/bridge.js';

const OPTIONS = { nonce: 'bm9uY2U+/w==', appOrigin: 'https://app.test' };
const SESSION = 'a'.repeat(32);

describe('withBridge', () => {
  test('puts the nonced script first in the head and leaves the rest as it was', () => {
    const html = '<!DOCTYPE html><html lang="es"><head data-x="</head><head>"><style>p{}</style></head><body><p>x</p></body></html>';

    const served = withBridge(html, OPTIONS);

    const at = html.indexOf('<style>');
    expect(served.startsWith(`${html.slice(0, at)}<script nonce="${OPTIONS.nonce}">`)).toBe(true);
    expect(served.endsWith(html.slice(at))).toBe(true);
    expect(served.match(/<script/g)).toHaveLength(1);
    expect(served).toContain('"https://app.test"');
  });

  test.each(['', 'a"b', 'x y', '<', 'a'.repeat(200)])('refuses the nonce %j', (nonce) => {
    expect(() => withBridge('<html><head></head></html>', { ...OPTIONS, nonce })).toThrow(/nonce/);
  });

  test.each(['app.test', 'https://app.test/', 'https://app.test/x', 'javascript:alert(1)', '*'])('refuses %j as the app origin', (appOrigin) => {
    expect(() => withBridge('<html><head></head></html>', { ...OPTIONS, appOrigin })).toThrow(/origin/);
  });

  test('refuses a page that was not rebuilt by the sanitizer, which always writes a head', () => {
    expect(() => withBridge('<p>suelto</p>', OPTIONS)).toThrow(/head/);
  });
});

describe('the bridge protocol', () => {
  const select = { type: 'select', session: SESSION, elementId: 'cn-1', tag: 'p', text: 'hola' };

  test('accepts the three things a screen can say', () => {
    for (const message of [{ type: 'ready', session: SESSION }, select, { type: 'navigate', session: SESSION, path: 'pantallas/detalle.html' }]) {
      expect(designBridgeMessageSchema.parse(message)).toEqual(message);
    }
  });

  test.each([
    ['another type', { type: 'save', session: SESSION }],
    ['an extra field', { ...select, html: '<p>' }],
    ['no session', { type: 'ready' }],
    ['a short session', { type: 'ready', session: 'x' }],
    ['a path out of the design', { type: 'navigate', session: SESSION, path: '../../api/tokens' }],
    ['a path that is not a screen', { type: 'navigate', session: SESSION, path: 'a.css' }],
    ['too much text', { ...select, text: 'x'.repeat(201) }],
    ['an id that is not one', { ...select, elementId: 'a"] *' }],
  ])('rejects %s', (_name, message) => {
    expect(designBridgeMessageSchema.safeParse(message).success).toBe(false);
  });

  test('the app says only two things', () => {
    expect(designBridgeInitSchema.safeParse({ type: 'cn-init', session: SESSION }).success).toBe(true);
    expect(designBridgeCommandSchema.safeParse({ type: 'highlight', elementId: null }).success).toBe(true);
    expect(designBridgeCommandSchema.safeParse({ type: 'edit', elementId: 'a' }).success).toBe(false);
  });
});
