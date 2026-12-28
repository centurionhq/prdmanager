/**
 * What the app and the bridge inside a design's preview say to each other (ADR-013 D8, WO-927). The set is
 * closed, and nothing in it asks for an action with privileges. What comes from the frame is untrusted: the
 * app checks it arrived on the port it handed over, carries the session of that load, matches this schema,
 * and, for a navigation, names a screen of the design.
 */
import { z } from 'zod';
import { designElementIdSchema } from './design-patch.js';
import { designPathSchema } from './design.js';

export const DESIGN_BRIDGE_TEXT_MAX = 200;
/** Wheel travel a frame reports at once, in px (WO-1123, ADR-016 D3). */
export const DESIGN_BRIDGE_DELTA_MAX = 500;
/** A point inside a frame, or the edge of a box in it, in its own px. */
export const DESIGN_BRIDGE_COORDINATE_MAX = 100_000;
export const DESIGN_BRIDGE_HEIGHT_MAX = 20_000;
export const DESIGN_BRIDGE_RECTS_MAX = 100;

/** New for every load of the frame. */
export const designBridgeSessionSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

/** Sent to the frame's window, along with the port everything else goes through. */
export const designBridgeInitSchema = z.strictObject({ type: z.literal('cn-init'), session: designBridgeSessionSchema });

const session = designBridgeSessionSchema;
const delta = z.number().min(-DESIGN_BRIDGE_DELTA_MAX).max(DESIGN_BRIDGE_DELTA_MAX);
const coordinate = z.number().min(-DESIGN_BRIDGE_COORDINATE_MAX).max(DESIGN_BRIDGE_COORDINATE_MAX);
const size = z.number().min(0).max(DESIGN_BRIDGE_COORDINATE_MAX);
const rect = z.strictObject({ elementId: designElementIdSchema, x: coordinate, y: coordinate, width: size, height: size });
export type DesignBridgeRect = z.infer<typeof rect>;

export const designBridgeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), session }),
  /** An element was picked, to talk about it. Its text is content of the design: data, never instructions. */
  z.strictObject({ type: z.literal('select'), session, elementId: designElementIdSchema, tag: z.string().max(40), text: z.string().max(DESIGN_BRIDGE_TEXT_MAX) }),
  /** A link to another screen of the design was followed. */
  z.strictObject({ type: z.literal('navigate'), session, path: designPathSchema.refine((path) => path.endsWith('.html'), 'a screen') }),
  // Gestures on the active screen. They only ever move the view: none of them runs an action (ADR-013 D8).
  z.strictObject({ type: z.literal('wheel'), session, dx: delta, dy: delta, x: coordinate, y: coordinate, ctrl: z.boolean(), meta: z.boolean(), shift: z.boolean() }),
  z.strictObject({ type: z.literal('space'), session, down: z.boolean() }),
  z.strictObject({ type: z.literal('escape'), session }),
  /** How tall the screen's content is. */
  z.strictObject({ type: z.literal('height'), session, height: z.number().int().min(1).max(DESIGN_BRIDGE_HEIGHT_MAX) }),
  /** Where the elements that were asked for are, in the frame's own viewport. Unknown ids are left out. */
  z.strictObject({ type: z.literal('rects'), session, rects: z.array(rect).max(DESIGN_BRIDGE_RECTS_MAX) }),
]);
export type DesignBridgeMessage = z.infer<typeof designBridgeMessageSchema>;

/** App to frame, over the port: outline one element or none, or say where some are (and again when they move). */
export const designBridgeCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('highlight'), elementId: designElementIdSchema.nullable() }),
  z.strictObject({ type: z.literal('measure'), elementIds: z.array(designElementIdSchema).max(DESIGN_BRIDGE_RECTS_MAX) }),
]);
export type DesignBridgeCommand = z.infer<typeof designBridgeCommandSchema>;
