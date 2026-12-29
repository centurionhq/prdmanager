/**
 * Where every screen goes on the board (WO-1129, SDD-160): one row per design, under its title, with its
 * `index.html` first and the others in the order they came. Nothing is stored: the same screens always land in
 * the same place, and adding some does not move the ones already there.
 */
export type Device = 'desktop' | 'tablet' | 'mobile';

export const DEVICES: Readonly<Record<Device, { readonly label: string; readonly width: number; readonly height: number }>> = {
  desktop: { label: '1280', width: 1280, height: 800 },
  tablet: { label: '768', width: 768, height: 1024 },
  mobile: { label: '375', width: 375, height: 812 },
};

/** A screen is as tall as its content, up to this. */
export const HEIGHT_MAX = 8000;
export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 4;

/** World px: the design title, then the screen's name, then the frame. */
export const TITLE_HEIGHT = 80;
export const NAME_HEIGHT = 80;
/** The line that says more of a design, under its title. */
export const CAPTION_HEIGHT = 80;
const GAP = 80;
const ROW_GAP = 100;
const FIT_PADDING = 24;

export interface LayoutDesign {
  readonly id: string;
  readonly title: string;
  readonly screens: readonly string[];
  /** A deck: its slides go in two columns, at 16:9 whatever they report. */
  readonly slides?: boolean;
  /** A line of text goes under its title. */
  readonly captioned?: boolean;
}

export interface FrameBox {
  readonly key: string;
  readonly designId: string;
  readonly path: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BoardLayout {
  readonly rows: readonly { readonly designId: string; readonly title: string; readonly y: number }[];
  readonly frames: readonly FrameBox[];
  readonly width: number;
  readonly height: number;
}

/** A path has no `:`, so the pair cannot be read two ways. */
export const frameKey = (designId: string, path: string): string => `${designId}:${path}`;

export function frameHeight(device: Device, content: number | undefined): number {
  return Math.min(HEIGHT_MAX, Math.max(DEVICES[device].height, content ?? 0));
}

const SLIDE_COLUMNS = 2;

const indexFirst = (screens: readonly string[]): string[] => [...screens].sort((a, b) => Number(b === 'index.html') - Number(a === 'index.html'));

export function boardLayout(designs: readonly LayoutDesign[], device: Device, heights: Readonly<Record<string, number>>): BoardLayout {
  const { width } = DEVICES[device];
  const rows: BoardLayout['rows'][number][] = [];
  const frames: FrameBox[] = [];
  let top = 0;
  for (const design of designs) {
    const y = top + TITLE_HEIGHT + (design.captioned ? CAPTION_HEIGHT : 0) + NAME_HEIGHT;
    const slideHeight = Math.round((width * 9) / 16);
    const row = indexFirst(design.screens).map((path, at): FrameBox => {
      const key = frameKey(design.id, path);
      if (!design.slides) return { key, designId: design.id, path, x: at * (width + GAP), y, width, height: frameHeight(device, heights[key]) };
      return { key, designId: design.id, path, x: (at % SLIDE_COLUMNS) * (width + GAP), y: y + Math.floor(at / SLIDE_COLUMNS) * (slideHeight + NAME_HEIGHT + GAP), width, height: slideHeight };
    });
    rows.push({ designId: design.id, title: design.title, y: top });
    frames.push(...row);
    const bottom = design.slides ? Math.max(y, ...row.map((frame) => frame.y + frame.height)) : y + Math.max(DEVICES[device].height, ...row.map((frame) => frame.height));
    top = bottom + ROW_GAP;
  }
  return {
    rows,
    frames,
    width: Math.max(0, ...frames.map((frame) => frame.x + frame.width)),
    height: Math.max(0, ...frames.map((frame) => frame.y + frame.height)),
  };
}

export interface View {
  readonly scale: number;
  /** Where the board's origin falls in the pane. */
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export const clampScale = (scale: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));

/** The view that shows the whole of `bounds` centred in the pane, never larger than real size. */
export function fitView(bounds: Size & { readonly x?: number; readonly y?: number }, pane: Size): View {
  const { width, height, x = 0, y = 0 } = bounds;
  const scale = width > 0 && height > 0 ? clampScale(Math.min(1, (pane.width - 2 * FIT_PADDING) / width, (pane.height - 2 * FIT_PADDING) / height)) : 1;
  return { scale, x: (pane.width - width * scale) / 2 - x * scale, y: (pane.height - height * scale) / 2 - y * scale };
}
