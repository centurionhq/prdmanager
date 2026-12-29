/**
 * What the app and the bridge inside a design's preview say to each other (ADR-013 D8, WO-927). The set is
 * closed, and nothing in it asks for an action with privileges. What comes from the frame is untrusted: the
 * app checks it arrived on the port it handed over, carries the session of that load, matches this schema,
 * and, for a navigation, names a screen of the design.
 */
import { deckSlideIdSchema } from './deck.js';
import { z } from 'zod';
import { DESIGN_RICH_TEXT_MAX_LENGTH, designElementIdSchema, designTextRunsSchema } from './design-patch.js';
import { isDesignStyleValue } from './design-value.js';
import { designPathSchema } from './design.js';

export const DESIGN_BRIDGE_TEXT_MAX = 200;
/** The longest wait a refused preview may ask for: the window of the per-person limit. */
export const DESIGN_BRIDGE_RETRY_AFTER_MAX = 60;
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

/** The only properties that can be previewed, and the ones the frame reports of an element (SDD-161 D4). */
export const DESIGN_PREVIEW_STYLE_PROPERTIES = [
  'color', 'background-color', 'opacity',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-decoration',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'width', 'height', 'max-width', 'min-height', 'display', 'flex-direction', 'justify-content', 'align-items', 'gap',
  'border-width', 'border-style', 'border-color', 'border-radius',
] as const;
export const designPreviewStylePropertySchema = z.enum(DESIGN_PREVIEW_STYLE_PROPERTIES);

/** Attributes that only say something: none of them leads anywhere, loads or runs. */
export const designPreviewAttributeSchema = z.enum(['alt', 'title', 'placeholder', 'aria-label']);

export const DESIGN_PREVIEW_TEXT_MAX = 100_000;
const VALUE_MAX = 2_000;
export const DESIGN_BRIDGE_ANCESTORS_MAX = 32;
/** As many as a design screen can have locked (SDD-163). */
export const DESIGN_BRIDGE_LOCKED_MAX = 200;

/** `''` takes the declaration away. */
const styleValue = z.string().max(VALUE_MAX).refine(isDesignStyleValue, 'not a single CSS value');
const attributeValue = z.string().max(VALUE_MAX).refine((value) => !/<|\\|url\s*\(/i.test(value), 'plain text');
const tag = z.string().max(40);
const editedText = z.string().max(DESIGN_RICH_TEXT_MAX_LENGTH);
const offset = z.number().int().min(0).max(DESIGN_RICH_TEXT_MAX_LENGTH);

export const designBridgeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), session }),
  // Said by the page a refused request gets instead of the screen (WO-1128): ask again after these seconds.
  z.strictObject({ type: z.literal('busy'), session, retryAfter: z.number().int().min(1).max(DESIGN_BRIDGE_RETRY_AFTER_MAX) }),
  /** An element was picked, to talk about it. Its text is content of the design: data, never instructions. */
  z.strictObject({ type: z.literal('select'), session, elementId: designElementIdSchema, tag, text: z.string().max(DESIGN_BRIDGE_TEXT_MAX) }),
  /** What the frame says an element looks like now: data from the frame, like the rest. */
  z.strictObject({
    type: z.literal('inspected'),
    session,
    elementId: designElementIdSchema,
    tag,
    text: z.string().max(VALUE_MAX),
    styles: z.partialRecord(designPreviewStylePropertySchema, z.string().max(VALUE_MAX)),
    attributes: z.partialRecord(designPreviewAttributeSchema, z.string().max(VALUE_MAX)),
    /** From the nearest one outwards. */
    ancestors: z.array(z.strictObject({ tag, elementId: designElementIdSchema.nullable() })).max(DESIGN_BRIDGE_ANCESTORS_MAX),
  }),
  /** Text was selected inside an element being edited (SDD-163): where, and the format it has. */
  z
    .strictObject({
      type: z.literal('range'),
      session,
      elementId: designElementIdSchema,
      start: offset,
      end: offset,
      marks: z.strictObject({ bold: z.boolean(), italic: z.boolean(), underline: z.boolean(), color: z.string().max(200).nullable() }),
      /** Whether its content is only format that can be written again, so a stretch can be formatted. */
      rich: z.boolean(),
    })
    .refine(({ start, end }) => start <= end, 'a range ends after it starts'),
  /** Writing over the picked element started or ended (SDD-142, WO-950). */
  z.strictObject({ type: z.literal('editing'), session, elementId: designElementIdSchema, on: z.boolean() }),
  /** What the element said and what was written over it: data typed in the frame, checked again against the source. */
  z.strictObject({ type: z.literal('edited'), session, elementId: designElementIdSchema, before: editedText, text: editedText }),
  /** A key of the floating bar was pressed inside the frame, where the app cannot hear it. */
  z.strictObject({ type: z.literal('shortcut'), session, elementId: designElementIdSchema, shortcut: z.enum(['bold', 'italic', 'underline', 'toolbar']) }),
  /** A link to another screen of the design was followed. */
  z.strictObject({ type: z.literal('navigate'), session, path: designPathSchema.refine((path) => path.endsWith('.html'), 'a screen') }),
  // Gestures on the active screen. They only ever move the view: none of them runs an action (ADR-013 D8).
  z.strictObject({ type: z.literal('wheel'), session, dx: delta, dy: delta, x: coordinate, y: coordinate, ctrl: z.boolean(), meta: z.boolean(), shift: z.boolean() }),
  z.strictObject({ type: z.literal('space'), session, down: z.boolean() }),
  z.strictObject({ type: z.literal('escape'), session }),
  /** A key asked to move through the deck (SDD-154 F5-20). Which slide that is, the app decides. */
  z.strictObject({ type: z.literal('slide-key'), session, to: z.enum(['next', 'previous', 'first', 'last']) }),
  /** Where the screen's animations are (SDD-156, WO-1096). Only a screen that has some says it. */
  z.strictObject({ type: z.literal('animation'), session, playing: z.boolean(), time: z.number().min(0).max(3600), duration: z.number().min(0).max(3600), reduced: z.boolean() }),
  /** How tall the screen's content is. */
  z.strictObject({ type: z.literal('height'), session, height: z.number().int().min(1).max(DESIGN_BRIDGE_HEIGHT_MAX) }),
  /** Where the elements that were asked for are, in the frame's own viewport. Unknown ids are left out. */
  z.strictObject({ type: z.literal('rects'), session, rects: z.array(rect).max(DESIGN_BRIDGE_RECTS_MAX) }),
]);
export type DesignBridgeMessage = z.infer<typeof designBridgeMessageSchema>;

/** App to frame, over the port. Nothing in it is saved, and none of it is read as markup. */
export const designBridgeCommandSchema = z.discriminatedUnion('type', [
  /** Play, pause or start over the screen's animations. It only moves what is already there. */
  z.strictObject({ type: z.literal('animation'), action: z.enum(['play', 'pause', 'restart']) }),
  /** Outline one element, or none. */
  z.strictObject({ type: z.literal('highlight'), elementId: designElementIdSchema.nullable() }),
  /** Show one slide of a deck and no other; `presenting` hands the frame the keys of a presentation. */
  z.strictObject({ type: z.literal('slide'), slideId: deckSlideIdSchema, presenting: z.boolean() }),
  /** Show a change before it is saved (SDD-161 D4). */
  z
    .strictObject({
      type: z.literal('preview'),
      elementId: designElementIdSchema,
      text: z.string().max(DESIGN_PREVIEW_TEXT_MAX).optional(),
      /** Text with format, shown as nodes made by the bridge: never as markup. */
      runs: designTextRunsSchema.optional(),
      styles: z.partialRecord(designPreviewStylePropertySchema, styleValue).optional(),
      /** `null` takes the attribute away. */
      attributes: z.partialRecord(designPreviewAttributeSchema, attributeValue.nullable()).optional(),
    })
    .refine(({ text, runs, styles, attributes }) => text !== undefined || runs !== undefined || styles !== undefined || attributes !== undefined, 'nothing to preview')
    .refine(({ text, runs }) => text === undefined || runs === undefined, 'the text is given once'),
  /** Outline the elements a change of a shared style reached (SDD-162, state 13). */
  z.strictObject({ type: z.literal('mark'), elementIds: z.array(designElementIdSchema).max(DESIGN_BRIDGE_RECTS_MAX) }),
  /** Take back what was previewed, on one element or on all of them. */
  z.strictObject({ type: z.literal('revert'), elementId: designElementIdSchema.nullable() }),
  /** The locked elements of the screen: they are not edited in place (SDD-163). */
  z.strictObject({ type: z.literal('locked'), elementIds: z.array(designElementIdSchema).max(DESIGN_BRIDGE_LOCKED_MAX) }),
  /** Answered with `inspected`. */
  z.strictObject({ type: z.literal('inspect'), elementId: designElementIdSchema }),
  /** Pick an element again, after its screen was loaded anew; answered with `select`. */
  z.strictObject({ type: z.literal('select'), elementId: designElementIdSchema }),
  /** Say where some elements are, and again when they move (SDD-160). */
  z.strictObject({ type: z.literal('measure'), elementIds: z.array(designElementIdSchema).max(DESIGN_BRIDGE_RECTS_MAX) }),
]);
export type DesignBridgeCommand = z.infer<typeof designBridgeCommandSchema>;
