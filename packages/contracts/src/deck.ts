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
