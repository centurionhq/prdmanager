import { describe, expect, it } from 'vitest';
import { targetDisplay } from '../../src/routes/audit/target-display.js';

const ID = 'a70bc21e-506c-4612-9239-5fa8709ccbd6';

describe('targetDisplay', () => {
  it('names the kind of an opaque id, shortens it and keeps the whole one', () => {
    expect(targetDisplay('organization.invitation.created', ID)).toEqual({ text: 'Invitación a70bc21e…', title: ID });
    expect(targetDisplay('project.member.added', ID).text).toBe('Persona a70bc21e…');
  });

  it('only shortens when the action does not say what it is', () => {
    expect(targetDisplay('mcp.something', ID)).toEqual({ text: 'a70bc21e…', title: ID });
  });

  it('leaves a readable id as it is', () => {
    expect(targetDisplay('work_order.claimed', 'WO-001')).toEqual({ text: 'WO-001' });
  });
});
