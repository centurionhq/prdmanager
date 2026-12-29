/** WO-850: the working rules an assistant receives from the MCP server. */
import { describe, expect, test } from 'vitest';
import { ARCHIVE_CATEGORIES } from '@prdm/core';
import { REQUIRED_SECTIONS } from '@prdm/core/domain';
import { PRDM_INSTRUCTIONS } from '../../src/lib.js';

const MAX_LENGTH = 4096;

describe('PRDM_INSTRUCTIONS (WO-850)', () => {
  test('fits in the size an MCP client is expected to take', () => {
    expect(PRDM_INSTRUCTIONS.length).toBeGreaterThan(0);
    expect(PRDM_INSTRUCTIONS.length).toBeLessThanOrEqual(MAX_LENGTH);
  });

  test('states the lineage and the gate of each step', () => {
    expect(PRDM_INSTRUCTIONS).toContain('BC -> PRD/FR -> SDD/ADR -> WO');
    for (const kind of ['BC', 'PRD', 'FR'] as const) {
      for (const heading of REQUIRED_SECTIONS[kind]) expect(PRDM_INSTRUCTIONS).toContain(heading);
    }
    for (const word of ['justified_by', 'architects', 'impacts_paths', '## Tareas', 'publish_document', 'generate_work_orders']) {
      expect(PRDM_INSTRUCTIONS).toContain(word);
    }
  });

  test('orders the work: claim, then context, then tests and review, commit, complete', () => {
    const steps = ['claim_work_order', 'get_work_order_context', 'TDD', 'Refs: WO-', 'complete_work_order'];
    const positions = steps.map((step) => PRDM_INSTRUCTIONS.indexOf(step));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(PRDM_INSTRUCTIONS).toMatch(/después del último commit/);
    expect(PRDM_INSTRUCTIONS).toMatch(/revisión de código/);
  });

  test('explains cancelling: category and reason, never with a commit, not admin-only', () => {
    expect(PRDM_INSTRUCTIONS).toContain('archive_work_order');
    for (const category of ARCHIVE_CATEGORIES) expect(PRDM_INSTRUCTIONS).toContain(category);
    expect(PRDM_INSTRUCTIONS).toMatch(/motivo/);
    expect(PRDM_INSTRUCTIONS).toMatch(/nunca canceles[^.]*commit/i);
    expect(PRDM_INSTRUCTIONS).toMatch(/admin, editor o developer/);
  });

  test('asks for the approved design before writing code and a comparison after, reporting differences (WO-1213)', () => {
    const steps = ['get_work_order_context', 'read_design_file', 'TDD', 'diff_design', 'complete_work_order'];
    const section = PRDM_INSTRUCTIONS.slice(PRDM_INSTRUCTIONS.indexOf('IMPLEMENTAR UNA WO'), PRDM_INSTRUCTIONS.indexOf('CANCELAR'));
    const positions = steps.map((step) => section.indexOf(step));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    for (const phrase of [/revisión aprobada/, /informa las diferencias/, /sin versión aprobada/, /contradice/]) expect(section).toMatch(phrase);
  });
});
