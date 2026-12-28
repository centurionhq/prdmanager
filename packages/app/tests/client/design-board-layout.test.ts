/** WO-1129 (SDD-160): where every screen of every design goes on the board, and the view that shows them all. */
import { describe, expect, it } from 'vitest';
import { boardLayout, DEVICES, fitView, frameHeight, frameKey, type LayoutDesign } from '../../src/components/DesignBoard/board-layout';

const design = (id: string, screens: string[]): LayoutDesign => ({ id, title: `Diseño ${id}`, screens });

type Box = { x: number; y: number; width: number; height: number };
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const overlapping = (boxes: readonly Box[]) => boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlap(a, b)));

describe('boardLayout', () => {
  it('is empty without screens', () => {
    expect(boardLayout([], 'desktop', {})).toEqual({ rows: [], frames: [], width: 0, height: 0 });
  });

  it('puts one screen at the size of the device, under its title', () => {
    const { rows, frames, width, height } = boardLayout([design('a', ['index.html'])], 'desktop', {});
    expect(frames).toEqual([{ key: frameKey('a', 'index.html'), designId: 'a', path: 'index.html', x: 0, y: frames[0]!.y, width: 1280, height: 800 }]);
    expect(rows).toEqual([{ designId: 'a', title: 'Diseño a', y: 0 }]);
    expect(frames[0]!.y).toBeGreaterThan(0);
    expect([width, height]).toEqual([1280, frames[0]!.y + 800]);
  });

  it('gives a design one row, with index.html first and the rest as they came', () => {
    const { frames } = boardLayout([design('a', ['aviso.html', 'detalle.html', 'index.html'])], 'mobile', {});
    expect(frames.map((frame) => frame.path)).toEqual(['index.html', 'aviso.html', 'detalle.html']);
    expect(new Set(frames.map((frame) => frame.y)).size).toBe(1);
    expect(frames.map((frame) => frame.width)).toEqual([375, 375, 375]);
  });

  it('keeps 50 screens of several designs, of different heights, from overlapping', () => {
    const designs = Array.from({ length: 5 }, (_, d) => design(`d${d}`, Array.from({ length: 10 }, (_, s) => `p${s}.html`)));
    const heights = Object.fromEntries(designs.flatMap((d, i) => d.screens.map((path, j) => [frameKey(d.id, path), 800 + ((i + j) % 4) * 900])));
    const { frames, rows, width, height } = boardLayout(designs, 'desktop', heights);
    expect(frames).toHaveLength(50);
    expect(overlapping(frames)).toBe(false);
    // A title sits above the frames of its row and below those of the previous one.
    for (const row of rows.slice(1)) {
      const above = frames.filter((frame) => frame.y < row.y);
      expect(Math.max(...above.map((frame) => frame.y + frame.height))).toBeLessThan(row.y);
    }
    expect(width).toBe(Math.max(...frames.map((frame) => frame.x + frame.width)));
    expect(height).toBe(Math.max(...frames.map((frame) => frame.y + frame.height)));
  });

  it('does not move what is there when a screen or a design is added', () => {
    const before = boardLayout([design('a', ['index.html', 'b.html'])], 'desktop', {});
    const after = boardLayout([design('a', ['index.html', 'b.html', 'c.html']), design('z', ['index.html'])], 'desktop', {});
    expect(after.frames.slice(0, 2)).toEqual(before.frames);
  });

  it('keeps the title of a design that has no screen yet', () => {
    const { rows, frames, height } = boardLayout([design('a', []), design('b', ['index.html'])], 'desktop', {});
    expect(rows.map((row) => row.designId)).toEqual(['a', 'b']);
    expect(frames[0]!.y).toBeGreaterThan(rows[1]!.y);
    expect(rows[1]!.y).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
  });

  it('bounds the height a screen reports', () => {
    expect(frameHeight('desktop', undefined)).toBe(DEVICES.desktop.height);
    expect(frameHeight('desktop', 100)).toBe(DEVICES.desktop.height);
    expect(frameHeight('desktop', 2400)).toBe(2400);
    expect(frameHeight('desktop', 1e9)).toBe(8000);
  });
});

describe('fitView', () => {
  it('centres everything inside the pane, never past 100 %', () => {
    const view = fitView({ width: 4000, height: 2000 }, { width: 848, height: 500 });
    expect(view.scale).toBeCloseTo(0.2, 5);
    expect(view.x).toBeCloseTo(24, 5);
    expect(view.y).toBeCloseTo((500 - 400) / 2, 5);

    expect(fitView({ width: 100, height: 100 }, { width: 800, height: 600 })).toEqual({ scale: 1, x: 350, y: 250 });
  });

  it('stays within the zoom bounds with nothing or too much to show', () => {
    expect(fitView({ width: 0, height: 0 }, { width: 800, height: 600 }).scale).toBe(1);
    expect(fitView({ width: 1e7, height: 10 }, { width: 800, height: 600 }).scale).toBe(0.05);
  });
});
