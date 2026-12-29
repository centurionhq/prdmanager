/** WO-950: text written over the screen keeps the format of what it did not touch. */
import { describe, expect, it } from 'vitest';
import { spliceRuns } from '../../src/routes/construir/element/element-source.js';

const RUNS = [{ text: 'Uno ' }, { text: 'dos', bold: true }, { text: ' tres' }];

describe('spliceRuns', () => {
  it('changes only the stretch that changed, with the format it had', () => {
    expect(spliceRuns(RUNS, 'Uno doce tres')).toEqual([{ text: 'Uno ' }, { text: 'doce', bold: true }, { text: ' tres' }]);
  });

  it('adds at the end with the format of what comes before', () => {
    expect(spliceRuns(RUNS, 'Uno dos tres ya')).toEqual([{ text: 'Uno ' }, { text: 'dos', bold: true }, { text: ' tres ya' }]);
  });

  it('adds at the start with the format of what comes after, and drops what was emptied', () => {
    expect(spliceRuns(RUNS, '¡Uno dos tres')).toEqual([{ text: '¡Uno ' }, { text: 'dos', bold: true }, { text: ' tres' }]);
    expect(spliceRuns(RUNS, 'Uno  tres')).toEqual([{ text: 'Uno  tres' }]);
    expect(spliceRuns(RUNS, '')).toEqual([]);
  });

  it('leaves the same text as it was', () => {
    expect(spliceRuns(RUNS, 'Uno dos tres')).toEqual(RUNS);
  });
});
