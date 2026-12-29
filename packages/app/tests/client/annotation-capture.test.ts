/** WO-1074: what is sent to be drawn for people, screen by screen, numbered as the words number it. */
import { describe, expect, it } from 'vitest';
import { captureShots, drawn, noted, type Screen } from '../../src/routes/construir/annotations.js';

const screen = (path: string): Screen => ({ designId: 'd1', title: 'Panel', path, layers: [], rects: [], size: { width: 1280.4, height: 721.6 } });

describe('captureShots', () => {
  it('is one picture per marked screen, in whole pixels, with the numbers of the words', () => {
    let marks = noted([], screen('index.html'), { x: 5, y: 6 }, 'primera');
    marks = noted(marks, screen('otra.html'), { x: 7, y: 8 }, 'segunda');
    marks = [...marks, drawn(marks, screen('index.html'), 'rect', { x: 0, y: 0 }, { x: 40, y: 40 })!];

    expect(captureShots(marks)).toEqual([
      { designId: 'd1', path: 'index.html', width: 1280, height: 722, marks: [{ number: 1, tool: 'text', from: { x: 5, y: 6 }, to: { x: 5, y: 6 }, note: 'primera' }, { number: 2, tool: 'rect', from: { x: 0, y: 0 }, to: { x: 40, y: 40 } }] },
      { designId: 'd1', path: 'otra.html', width: 1280, height: 722, marks: [{ number: 3, tool: 'text', from: { x: 7, y: 8 }, to: { x: 7, y: 8 }, note: 'segunda' }] },
    ]);
  });
});
