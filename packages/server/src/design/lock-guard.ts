/**
 * What a lock protects (SDD-163, WO-1172): every element of the parsed screen that carries the locked id,
 * with everything inside it, and that it goes on existing and being shown. It is compared as parsed, so that
 * how a tag is quoted does not matter and what would hide or swallow the element does. Where it is in the
 * screen, an ancestor's attributes, shared CSS and variables are not protected.
 */
import { createHash } from 'node:crypto';
import type { DefaultTreeAdapterTypes } from 'parse5';
import type { DesignLockTarget } from '@prdm/contracts';
import type { LockedDesign } from '@prdm/db';
import { ELEMENT_ID_ATTRIBUTE } from './element-ids.js';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';
import { survivesSanitizing } from './sanitize.js';

export interface LockedElement extends DesignLockTarget {
  tag: string;
}

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

/** Shut, or showing something else, unless something outside the lock says otherwise. */
const KEPT_OUT_OF_SIGHT: ReadonlySet<string> = new Set(['details', 'dialog', 'datalist', 'progress', 'meter']);

const childrenOf = (node: Node): Node[] => ('childNodes' in node ? node.childNodes : []);
const idOf = (element: Element): string | undefined => element.attrs.find((attribute) => attribute.name === ELEMENT_ID_ATTRIBUTE)?.value;

/** The elements of a screen that carry an id, by id, as written: the copies the parser makes included. */
function carriersOf(content: string | undefined): Map<string, Element[]> {
  const carriers = new Map<string, Element[]>();
  if (content === undefined) return carriers;
  const visit = (node: Node): void => {
    if ('tagName' in node) {
      const id = idOf(node);
      if (id !== undefined) carriers.set(id, [...(carriers.get(id) ?? []), node]);
    }
    childrenOf(node).forEach(visit);
  };
  try {
    visit(parseDesignHtml(content));
  } catch (error: unknown) {
    if (!(error instanceof DesignTooComplexError)) throw error;
  }
  return carriers;
}

/** A digest of a subtree made of its children's: each node is read once, however many locks are nested. */
function digestOf(node: Node, known: Map<Node, string>): string {
  const cached = known.get(node);
  if (cached) return cached;
  let own: unknown;
  if ('tagName' in node) own = [node.tagName, node.namespaceURI, node.attrs.map(({ prefix, name, value }) => [prefix ?? '', name, value])];
  else if ('value' in node) own = node.value;
  else own = [node.nodeName, 'data' in node ? node.data : ''];
  const inside = 'content' in node ? childrenOf(node.content) : childrenOf(node);
  const digest = createHash('sha256')
    .update(JSON.stringify([own, inside.map((child) => digestOf(child, known))]))
    .digest('base64');
  known.set(node, digest);
  return digest;
}

/** Whether the preview would still have it where a person can see it. */
function placeOf(element: Element): string {
  let dropped = false;
  let kept = 0;
  for (let node: Node | null = element; node && 'tagName' in node; node = node.parentNode) {
    if (!survivesSanitizing(node)) dropped = true;
    if (node !== element && KEPT_OUT_OF_SIGHT.has(node.tagName)) kept += 1;
  }
  return `${dropped ? 'dropped' : 'shown'} ${kept}`;
}

async function states(design: LockedDesign, targets: readonly DesignLockTarget[]): Promise<Map<DesignLockTarget, { tag: string; state: string } | null>> {
  const screens = new Map<string, Map<string, Element[]>>();
  const digests = new Map<Node, string>();
  const found = new Map<DesignLockTarget, { tag: string; state: string } | null>();
  for (const target of targets) {
    let screen = screens.get(target.path);
    if (!screen) screens.set(target.path, (screen = carriersOf((await design.readFile(target.path))?.content)));
    const elements = screen.get(target.elementId);
    const state = elements?.map((element) => `${placeOf(element)} ${digestOf(element, digests)}`).join('\n');
    found.set(target, elements ? { tag: elements[0]!.tagName, state: state! } : null);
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
  const before = await states(design, locks);
  return async () => {
    const after = await states(design, locks);
    return locks.flatMap((lock) => {
      const was = before.get(lock);
      return was && after.get(lock)?.state !== was.state ? [{ path: lock.path, elementId: lock.elementId, tag: was.tag }] : [];
    });
  };
}

/**
 * The locked elements of a screen that `written` repeats. Ids are handed out again when a screen is saved,
 * so a second copy of a locked element could take its lock and leave the one on screen free.
 */
export async function repeatedLocks(design: LockedDesign, path: string, written: string): Promise<LockedElement[]> {
  const locks = (await design.listLocks()).filter((lock) => lock.path === path);
  if (locks.length === 0) return [];
  const before = carriersOf((await design.readFile(path))?.content);
  const after = carriersOf(written);
  return locks.flatMap(({ elementId }) => {
    const now = after.get(elementId) ?? [];
    return now.length > Math.max(1, before.get(elementId)?.length ?? 0) ? [{ path, elementId, tag: now[0]!.tagName }] : [];
  });
}

/**
 * Whether every one of those elements is locked, or inside one that is: what is asked about them could only
 * be refused. `lockedIds` are those of their screen.
 */
export function areUnderLock(content: string, lockedIds: ReadonlySet<string>, elementIds: readonly string[]): boolean {
  if (lockedIds.size === 0) return false;
  const carriers = carriersOf(content);
  return elementIds.every((elementId) => {
    for (let node: Node | null = carriers.get(elementId)?.[0] ?? null; node && 'tagName' in node; node = node.parentNode) {
      if (lockedIds.has(idOf(node) ?? '')) return true;
    }
    return false;
  });
}
