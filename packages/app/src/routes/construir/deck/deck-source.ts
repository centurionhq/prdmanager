/**
 * The slides of a deck as the app reads them from its source (SDD-154 F5-21). The source is untrusted: it is
 * parsed into an inert document, where nothing runs and nothing is fetched, and only its text is taken. The
 * same reading as the server's `design/deck.ts`.
 */
import { deckSlideIdSchema } from '@prdm/contracts';

export interface Slide {
  readonly id: string;
  /** Its place in the deck, from 1. */
  readonly number: number;
  readonly title: string;
  readonly notes: string;
  /** The elements it holds, to know which slide a comment or a pick is on. */
  readonly elementIds: ReadonlySet<string>;
}

export type SlideStep = 'next' | 'previous' | 'first' | 'last';

const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim();
const TITLE_MAX = 200;

/** What a slide shows, without its notes. */
function shownText(slide: Element): string {
  const copy = slide.cloneNode(true) as Element;
  for (const notes of copy.querySelectorAll('aside.notes')) notes.remove();
  return copy.textContent ?? '';
}

export function readSlides(source: string): Slide[] {
  const document = new DOMParser().parseFromString(source, 'text/html');
  const slides = [...document.querySelectorAll('body > section.slide')].filter((slide) => deckSlideIdSchema.safeParse(slide.id).success);
  return slides.map((slide, index) => {
    const notes = [...slide.querySelectorAll('aside.notes')].filter((aside) => !aside.parentElement?.closest('aside.notes'));
    const heading = [...slide.querySelectorAll('h1,h2,h3,h4,h5,h6')].find((candidate) => !candidate.closest('aside.notes'));
    return {
      id: slide.id,
      number: index + 1,
      title: (spaced(heading?.textContent ?? '') || spaced(shownText(slide))).slice(0, TITLE_MAX),
      notes: notes.map((aside) => spaced(aside.textContent ?? '')).join('\n'),
      elementIds: new Set([slide, ...slide.querySelectorAll('[data-cn-id]')].filter((element) => element.hasAttribute('data-cn-id')).map((element) => element.getAttribute('data-cn-id')!)),
    };
  });
}

/** A slide of a screen, as the board names it: `#` is not a character of a design's file names. */
export const slidePath = (path: string, slide: string): string => `${path}#${slide}`;

export function splitScreen(screen: string): { path: string; slide?: string } {
  const [path, slide] = screen.split('#') as [string, string?];
  return slide === undefined ? { path } : { path, slide };
}

/** The key of the file a board key is served from. */
export const fileKeyOf = (key: string): string => key.split('#')[0]!;

/** The slide a step leads to, without leaving the deck. */
export function stepSlide(slides: readonly { readonly id: string }[], from: string, step: SlideStep): string {
  const at = Math.max(0, slides.findIndex((slide) => slide.id === from));
  const to = step === 'first' ? 0 : step === 'last' ? slides.length - 1 : Math.min(slides.length - 1, Math.max(0, at + (step === 'next' ? 1 : -1)));
  return slides[to]?.id ?? from;
}

/** The keys that turn a page in the app, as the bridge's do inside a frame. */
export const SLIDE_KEYS: Readonly<Record<string, SlideStep>> = { ArrowRight: 'next', ArrowLeft: 'previous', PageDown: 'next', PageUp: 'previous', Home: 'first', End: 'last' };
