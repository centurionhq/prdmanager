/** WO-1041 (SDD-154 F5-20): the closed set the app and the bridge use to move through a deck. */
import { describe, expect, test } from 'vitest';
import { designBridgeCommandSchema, designBridgeMessageSchema } from '../../src/index.js';

const session = 'sesion-de-prueba-0123456789';

describe('slides over the bridge', () => {
  test('the app asks for one slide, on the board or presenting', () => {
    for (const presenting of [false, true]) {
      const command = { type: 'slide', slideId: 's2', presenting };
      expect(designBridgeCommandSchema.parse(command)).toEqual(command);
    }
  });

  test.each([
    { type: 'slide', slideId: '"]body', presenting: false },
    { type: 'slide', slideId: '', presenting: false },
    { type: 'slide', slideId: 's1' },
    { type: 'slide', slideId: 's1', presenting: true, html: '<b>' },
  ])('refuses the command %o', (command) => {
    expect(designBridgeCommandSchema.safeParse(command).success).toBe(false);
  });

  test('the frame only says which way the keyboard asked to go', () => {
    for (const to of ['next', 'previous', 'first', 'last']) {
      expect(designBridgeMessageSchema.safeParse({ type: 'slide-key', session, to }).success).toBe(true);
    }
    expect(designBridgeMessageSchema.safeParse({ type: 'slide-key', session, to: 's9' }).success).toBe(false);
    expect(designBridgeMessageSchema.safeParse({ type: 'slide-key', session, to: 'next', slideId: 's1' }).success).toBe(false);
  });
});
