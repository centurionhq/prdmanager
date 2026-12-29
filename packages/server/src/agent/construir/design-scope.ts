/**
 * Which design a turn may change the shared styles of (SDD-162, WO-1164). It comes from what the person has
 * selected on the canvas, or from the conversation having only one; the model never chooses it.
 */
import type { ConstruirTarget } from '@prdm/contracts';
import type { DesignRecord } from '@prdm/db';

export type DesignScope =
  | { kind: 'design'; designId: string }
  | { kind: 'ambiguous' }
  /** The target names a design that is not this conversation's. */
  | { kind: 'unknown' }
  /** There is none, or the target is one element: that is not a change of the whole design. */
  | { kind: 'none' };

/** `designs` are the conversation's own. One with no revision yet has no files to change. */
export function resolveDesignScope(designs: readonly Pick<DesignRecord, 'id' | 'revision'>[], target: ConstruirTarget | undefined): DesignScope {
  if (target) {
    if (!designs.some((design) => design.id === target.designId)) return { kind: 'unknown' };
    return 'elementId' in target ? { kind: 'none' } : { kind: 'design', designId: target.designId };
  }
  const written = designs.filter((design) => design.revision > 0);
  if (written.length > 1) return { kind: 'ambiguous' };
  return written[0] ? { kind: 'design', designId: written[0].id } : { kind: 'none' };
}
