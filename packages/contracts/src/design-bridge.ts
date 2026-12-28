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

/** New for every load of the frame. */
export const designBridgeSessionSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

/** Sent to the frame's window, along with the port everything else goes through. */
export const designBridgeInitSchema = z.strictObject({ type: z.literal('cn-init'), session: designBridgeSessionSchema });

const session = designBridgeSessionSchema;

export const designBridgeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), session }),
  /** An element was picked, to talk about it. Its text is content of the design: data, never instructions. */
  z.strictObject({ type: z.literal('select'), session, elementId: designElementIdSchema, tag: z.string().max(40), text: z.string().max(DESIGN_BRIDGE_TEXT_MAX) }),
  /** A link to another screen of the design was followed. */
  z.strictObject({ type: z.literal('navigate'), session, path: designPathSchema.refine((path) => path.endsWith('.html'), 'a screen') }),
]);
export type DesignBridgeMessage = z.infer<typeof designBridgeMessageSchema>;

/** App to frame, over the port: outline one element, or none. */
export const designBridgeCommandSchema = z.strictObject({ type: z.literal('highlight'), elementId: designElementIdSchema.nullable() });
export type DesignBridgeCommand = z.infer<typeof designBridgeCommandSchema>;
