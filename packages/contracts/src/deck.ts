/**
 * The deck format (SDD-154 F5-19): one HTML document whose body holds a `<section class="slide" id>` per
 * slide, in order; the speaker's notes of a slide are an `<aside class="notes">` inside it, never shown on it.
 */
import { z } from 'zod';

export const DECK_SLIDE_CLASS = 'slide';
export const DECK_NOTES_CLASS = 'notes';
export const DECK_MAX_SLIDES = 100;

export const deckSlideIdSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);

export const deckSlideSchema = z.object({ id: deckSlideIdSchema, title: z.string(), notes: z.string() });
export type DeckSlide = z.infer<typeof deckSlideSchema>;

/** The changes made to a deck's slides (SDD-154 F5-22): a closed set, none of which takes markup. */
export const deckOperationSchema = z.discriminatedUnion('kind', [
  /** `to` is the place it ends up in, from 1. */
  z.strictObject({ kind: z.literal('move'), slideId: deckSlideIdSchema, to: z.number().int().min(1).max(DECK_MAX_SLIDES) }),
  z.strictObject({ kind: z.literal('duplicate'), slideId: deckSlideIdSchema }),
  z.strictObject({ kind: z.literal('delete'), slideId: deckSlideIdSchema }),
]);
export type DeckOperation = z.infer<typeof deckOperationSchema>;

export const deckEditRequestSchema = z.strictObject({ expectedRevision: z.number().int().positive(), operation: deckOperationSchema });
export type DeckEditRequest = z.infer<typeof deckEditRequestSchema>;
