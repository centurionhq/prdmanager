/**
 * Where the floating bar goes (SDD-163 B-09): above the picked element, below it when it does not fit, and
 * never outside the canvas. An element wholly in view with room on neither side is covered on the roomier one:
 * on a phone, a whole screen keeps its lower part free to be pressed. Everything is in the canvas's own pixels, so the bar keeps its size at any zoom.
 */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Bounds {
  /** What floats over the top of the canvas, which the bar does not cover. */
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface Place {
  readonly left: number;
  readonly top: number;
  readonly below: boolean;
}

const GAP = 8;

const within = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, max));

export function placeToolbar(anchor: Box, bar: { readonly width: number; readonly height: number }, bounds: Bounds): Place {
  const floor = bounds.top + GAP;
  const above = anchor.y - bar.height - GAP;
  const roomAbove = anchor.y - floor;
  const roomBelow = bounds.height - (anchor.y + anchor.height);
  const inView = roomAbove >= 0 && roomBelow >= 0;
  const fitsBelow = roomBelow >= bar.height + GAP * 2;
  const below = above < floor && !(inView && !fitsBelow && roomAbove > roomBelow);
  return {
    left: within(anchor.x, GAP, bounds.width - bar.width - GAP),
    top: within(below ? anchor.y + anchor.height + GAP : above, floor, bounds.height - bar.height - GAP),
    below,
  };
}
