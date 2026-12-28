/**
 * WO-1123 (SDD-160, ADR-016 D3): what the bridge says about the view (gestures, content height, element
 * boxes) is closed and bounded like the rest of the protocol.
 */
import { describe, expect, test } from 'vitest';
import {
  DESIGN_BRIDGE_DELTA_MAX,
  DESIGN_BRIDGE_HEIGHT_MAX,
  DESIGN_BRIDGE_RECTS_MAX,
  designBridgeCommandSchema,
  designBridgeMessageSchema,
} from '../../src/design-bridge.js';

const session = 'a'.repeat(32);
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
