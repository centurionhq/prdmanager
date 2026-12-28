/**
 * Where the floating bar goes (SDD-163 B-09): above the picked element, below it when it does not fit, and
 * never outside the canvas. Everything is in the canvas's own pixels, so the bar keeps its size at any zoom.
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
  const below = above < floor;
  return {
    left: within(anchor.x, GAP, bounds.width - bar.width - GAP),
    top: within(below ? anchor.y + anchor.height + GAP : above, floor, bounds.height - bar.height - GAP),
    below,
  };
}
