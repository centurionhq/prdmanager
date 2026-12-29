/** WO-1130 (SDD-160, ADR-016 D5): which screens of the board are alive. */
import { describe, expect, it } from 'vitest';
import type { FrameBox } from '../../src/components/DesignBoard/board-layout';
import { liveFrames } from '../../src/components/DesignBoard/frame-policy';

/** Ten screens of 100 x 100 in a line, 100 apart. */
const FRAMES: FrameBox[] = Array.from({ length: 10 }, (_, i) => ({ key: `d:p${i}`, designId: 'd', path: `p${i}`, x: i * 200, y: 0, width: 100, height: 100 }));
const PANE = { width: 400, height: 100 };
const at = (x: number, scale = 1) => ({ x, y: 0, scale });
const live = (input: Partial<Parameters<typeof liveFrames>[0]> = {}) => liveFrames({ frames: FRAMES, view: at(0), pane: PANE, active: null, previous: [], cap: 5, margin: 0, ...input });

describe('liveFrames', () => {
  it('mounts what is in view, plus the margin', () => {
    expect([...live()].sort()).toEqual(['d:p0', 'd:p1']);
    expect([...live({ margin: 250 })].sort()).toEqual(['d:p0', 'd:p1', 'd:p2', 'd:p3']);
    expect(live({ view: at(5000) })).toEqual([]);
  });

  it('takes the zoom into account', () => {
    expect(live({ view: at(0, 0.25), cap: 20 })).toHaveLength(8);
  });

  it('keeps what it had after scrolling away, up to the cap, dropping the least recent', () => {
    let now = live({ cap: 3 });
    now = live({ view: at(-400), cap: 3, previous: now });
    expect(now.slice(0, 2).sort()).toEqual(['d:p2', 'd:p3']);
    expect(now).toHaveLength(3);
    now = live({ view: at(-1600), cap: 3, previous: now });
    expect(now.slice(0, 2).sort()).toEqual(['d:p8', 'd:p9']);
    expect(['d:p2', 'd:p3']).toContain(now[2]);
  });

  it('never drops the active screen', () => {
    expect(live({ view: at(-1600), cap: 1, active: 'd:p0' })).toEqual(['d:p0']);
    expect(live({ view: at(-1600), cap: 3, active: 'd:p0' })[0]).toBe('d:p0');
  });

  it('with more in view than the cap, keeps the ones nearest the middle', () => {
    expect([...live({ view: at(0, 0.25), cap: 2 })].sort()).toEqual(['d:p3', 'd:p4']);
  });

  it('forgets screens that are gone', () => {
    expect(live({ view: at(5000), previous: ['d:gone', 'd:p4'], active: 'd:gone' })).toEqual(['d:p4']);
  });
});
