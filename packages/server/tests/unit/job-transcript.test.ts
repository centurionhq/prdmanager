/** WO-984 — what a resumed generation job is told about its earlier attempts. */
import { describe, expect, test } from 'vitest';
import { restorable } from '../../src/design/job-transcript.js';

describe('a restored transcript', () => {
  test('does not claim that a call without a result never ran: a kill may have come after the write', () => {
    const call = { id: 'c1', name: 'append_design_file', argumentsJson: '{"path":"index.html","content":"<p>x</p>"}' };

    const restored = restorable([{ role: 'assistant', content: '', toolCalls: [call] }]);

    expect(restored).toHaveLength(2);
    expect(restored[1]).toMatchObject({ role: 'tool', toolCallId: 'c1' });
    expect(restored[1]!.content).toContain('may or may not have been applied');
  });
});
