/**
 * Which screens of the board hold a live frame (WO-1130, ADR-016 D5): those in view and around it, the active
 * one always, and those seen lately while there is room under the cap. It only decides what each place holds:
 * the places themselves, and their order in the DOM, never change, since moving a frame reloads it.
 */
import type { FrameBox, Size, View } from './board-layout';

/**
 * Measured on this project's development PC (L-22, WO-1141: `design-board-measure.spec.ts`, headless Chromium
 * at 1440 x 900, screens of a hundred table rows, machine under load). With 10, 30 and 50 live frames the
 * browser held 714, 842 and 856 MB (about 560 with none), kept 60 frames a second while the board moved, and
 * drew what was in view in 0.9 to 2.1 s. Fifty is the most that was measured, not a limit that was found.
 */
export const LIVE_FRAMES_MAX = 50;

export interface LiveFramesInput {
  readonly frames: readonly FrameBox[];
  readonly view: View;
  readonly pane: Size;
  readonly active: string | null;
  /** The previous answer: most recently seen first. */
  readonly previous: readonly string[];
  readonly cap?: number;
  /** Px around the pane that still count as in view. */
  readonly margin?: number;
}

export function liveFrames({ frames, view, pane, active, previous, cap = LIVE_FRAMES_MAX, margin = Math.round(pane.width / 4) }: LiveFramesInput): string[] {
  const seen = frames.flatMap((frame) => {
    const left = view.x + frame.x * view.scale;
    const top = view.y + frame.y * view.scale;
    const width = frame.width * view.scale;
    const height = frame.height * view.scale;
    if (left >= pane.width + margin || left + width <= -margin || top >= pane.height + margin || top + height <= -margin) return [];
    return [{ key: frame.key, far: Math.hypot(left + width / 2 - pane.width / 2, top + height / 2 - pane.height / 2) }];
  });
  const exists = new Set(frames.map((frame) => frame.key));
  const wanted = [
    ...(active !== null && exists.has(active) ? [active] : []),
    ...seen.sort((a, b) => a.far - b.far).map((frame) => frame.key),
    ...previous.filter((key) => exists.has(key)),
  ];
  return [...new Set(wanted)].slice(0, cap);
}
