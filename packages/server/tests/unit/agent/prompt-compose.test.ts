/** WO-972 — stable prefix, volatile turn block, one hash per section. */
import { describe, expect, test } from 'vitest';
import { composePrompt } from '../../../src/agent/prompt/compose.js';

const STABLE = { rules: 'Hard rules.', project: { name: 'Acme </x>', slug: 'acme', orgSlug: 'org' } };

describe('composePrompt (WO-972)', () => {
  test('the system message is byte-identical whatever the turn brings', () => {
    const first = composePrompt(STABLE, { today: '2026-12-28', document: null });
    const second = composePrompt(STABLE, { today: '2026-12-29', document: { docId: 'BC-001', kind: 'BC', workflowState: 'draft', title: 'T' }, plan: { tasks: [] } });

    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.turnContext).not.toBe(first.turnContext);
    expect(second.turnContext).toContain('BC-001');
    expect(first.turnContext).toContain('no document yet');
  });

  test('layers keep their order: rules, skills index, design system, project', () => {
    const { systemPrompt, sections } = composePrompt({ ...STABLE, designSystem: 'DESIGN', skillsIndex: 'SKILLS' }, { today: '2026-12-28', document: null });

    expect(sections.map((section) => section.name)).toEqual(['rules', 'skills', 'design_system', 'project', 'today', 'document']);
    expect(systemPrompt.indexOf('SKILLS')).toBeLessThan(systemPrompt.indexOf('DESIGN'));
    expect(sections.every((section) => /^[0-9a-f]{12}$/.test(section.hash))).toBe(true);
  });

  test('free text cannot close its fence', () => {
    expect(composePrompt(STABLE, { today: '2026-12-28', document: null }).systemPrompt).not.toContain('</x>');
  });
});
