/**
 * The slides of the conversation's decks (SDD-154 F5-21), read again when a deck changes, and the screens of the
 * board for them: one frame per slide, all served from the same page.
 */
import { useMemo } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { getDesignFile } from '../../../api/design.js';
import type { BoardFramesDesign } from '../use-board-frames.js';
import { useLoad } from '../use-load.js';
import { readSlides, type Slide } from './deck-source.js';

export type Decks = Readonly<Record<string, readonly Slide[]>>;

const written = (design: DesignProject): boolean => design.kind === 'deck' && design.revision > 0;

export function useDecks(orgSlug: string, projectSlug: string, designs: readonly DesignProject[]): { readonly decks: Decks; readonly failed: boolean } {
  const wanted = designs.filter(written);
  const key = wanted.map((design) => `${design.id}:${design.revision}`).join() || null;
  const loaded = useLoad(key, async () =>
    Object.fromEntries(
      await Promise.all(wanted.map(async (design) => [design.id, readSlides((await getDesignFile(orgSlug, projectSlug, design.id, 'index.html')).content)] as const)),
    ),
  );
  // What is known stays on screen while a new revision is read.
  const decks = useMemo<Decks>(() => loaded.data ?? {}, [loaded.data]);
  return { decks, failed: loaded.error !== null };
}

/** Each deck's page as its slides. One still being read has no screen yet, so its page is not loaded twice. */
export function slideScreens(designs: readonly BoardFramesDesign[], kinds: readonly DesignProject[], decks: Decks, failed: boolean, whole: string | undefined): BoardFramesDesign[] {
  return designs.map((design) => {
    const known = kinds.find((candidate) => candidate.id === design.id);
    if (!known || !written(known) || design.id === whole) return design;
    const slides = decks[design.id];
    // A page with no slide to show (or one that could not be read) is looked at as it is.
    if (slides?.length === 0 || (!slides && failed)) return design;
    return { ...design, screens: design.screens.flatMap((screen) => (screen.path === 'index.html' ? (slides ?? []).map((slide) => ({ ...screen, slide: { id: slide.id, number: slide.number, title: slide.title } })) : [screen])) };
  });
}
