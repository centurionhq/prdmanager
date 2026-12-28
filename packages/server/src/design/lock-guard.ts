/**
 * What a lock protects (SDD-163, WO-1172): the element's markup with everything inside it, and that it goes
 * on existing. It is compared as parsed, so that how a tag is quoted does not matter and what would hide or
 * swallow the element does. Where it is in the screen, shared CSS and variables are not protected.
 */
import type { DesignLockTarget } from '@prdm/contracts';
import type { LockedDesign } from '@prdm/db';
import { serializeOuter } from 'parse5';
import { indexElements, type SourceElement } from './element-ids.js';
import { DesignTooComplexError } from './parse.js';

export interface LockedElement extends DesignLockTarget {
  tag: string;
}

function elementsOf(content: string | undefined): SourceElement[] {
  if (content === undefined) return [];
  try {
    return indexElements(content);
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return [];
    throw error;
  }
}

/** The one element with that id: two of them leave no telling which is the locked one. */
function only(elements: readonly SourceElement[], id: string): SourceElement | null {
  const found = elements.filter((element) => element.id === id);
  return found.length === 1 ? found[0]! : null;
}

async function markup(design: LockedDesign, targets: readonly DesignLockTarget[]): Promise<Map<DesignLockTarget, { tag: string; html: string } | null>> {
  const screens = new Map<string, SourceElement[]>();
  const found = new Map<DesignLockTarget, { tag: string; html: string } | null>();
  for (const target of targets) {
    let elements = screens.get(target.path);
    if (!elements) screens.set(target.path, (elements = elementsOf((await design.readFile(target.path))?.content)));
    const element = only(elements, target.elementId);
    found.set(target, element && { tag: element.tag, html: serializeOuter(element.element) });
  }
  return found;
}

/**
 * Reads the locked elements before a write. The returned check gives those the write changed or removed; it
 * runs in the same transaction, on the design's locked row, so that nothing gets in between.
 */
export async function holdLocks(design: LockedDesign): Promise<() => Promise<LockedElement[]>> {
  const locks = await design.listLocks();
  if (locks.length === 0) return async () => [];
  const before = await markup(design, locks);
  return async () => {
    const after = await markup(design, locks);
    return locks.flatMap((lock) => {
      const was = before.get(lock);
      return was && after.get(lock)?.html !== was.html ? [{ path: lock.path, elementId: lock.elementId, tag: was.tag }] : [];
    });
  };
}

/**
 * Whether that element is locked, or inside one that is: what is asked about it could only be refused.
 * `lockedIds` are those of its screen.
 */
export function isUnderLock(content: string, lockedIds: ReadonlySet<string>, elementId: string): boolean {
  if (lockedIds.size === 0) return false;
  const elements = elementsOf(content);
  const locked = new Set<unknown>(elements.filter((element) => element.id !== undefined && lockedIds.has(element.id)).map((element) => element.element));
  let node: unknown = only(elements, elementId)?.element;
  while (node && !locked.has(node)) node = (node as { parentNode?: unknown }).parentNode;
  return Boolean(node);
}
