/** WO-945 — the fixed set of design requests, against what ships and a scripted server. No model is called. */
import { designKindSchema } from '@prdm/contracts';
import { loadDesignSystems, loadSkillCatalog } from '@prdm/design-content';
import { describe, expect, test } from 'vitest';
import { CASES, SKILL_CASES, SKILL_INDEX_BUDGET_BYTES, formatReport, runEvaluation, type DesignEvalDriver } from '../../scripts/eval-design.mjs';
import { colorsIn, lintDesign } from '../../src/design/lint.js';
import { validateDesign } from '../../src/design/validate.js';

describe('the fixed set of design requests (WO-945)', () => {
  test('asks for every kind of design once', () => {
    expect(CASES.map((evalCase) => evalCase.kind).sort()).toEqual([...designKindSchema.options].sort());
    expect(new Set(CASES.map((evalCase) => evalCase.id)).size).toBe(CASES.length);
  });

  test.each(CASES)('$id: a skill is offered for it and its seed, with the system tokens, is deliverable', async ({ kind }) => {
    const catalog = await loadSkillCatalog();
    const skills = catalog.offered.filter((skill) => skill.kinds.includes(kind as never));
    const system = (await loadDesignSystems()).find((candidate) => candidate.id === 'centurion')!;

    expect(skills.length).toBeGreaterThan(0);
    for (const skill of skills) {
      // As the skill says to start: the seed's placeholder tokens replaced by those of the active system.
      const content = skill.files.get('seed.html')!.replace(/(tokens:start[^\n]*\n)[\s\S]*?(\n[^\n]*tokens:end)/, `$1${system.tokens}$2`);
      const files = [{ path: 'index.html', content }];
      expect(validateDesign(files)).toEqual([]);
      expect(lintDesign(files, { allowedColors: colorsIn(system.tokens) }).filter((finding) => finding.severity === 'P0')).toEqual([]);
    }
  });
});

describe('the skills of the catalog (WO-1053)', () => {
  /** The skills the request of each kind already exercises. */
  const BASE = ['web-prototype', 'mobile-app', 'wireframe', 'dashboard', 'landing', 'document', 'deck', 'graphic', 'email'];

  test('every offered skill has a request, of a kind it covers', async () => {
    const offered = (await loadSkillCatalog()).offered;

    expect([...BASE, ...SKILL_CASES.map((evalCase) => evalCase.skill)].sort()).toEqual(offered.map((skill) => skill.id).sort());
    for (const { skill, kind } of SKILL_CASES) expect(offered.find((candidate) => candidate.id === skill)!.kinds, skill).toContain(kind);
  });

  test('the index that goes in every prompt stays within its budget', async () => {
    const index = (await loadSkillCatalog()).index();

    expect(Buffer.byteLength(index)).toBeLessThanOrEqual(SKILL_INDEX_BUDGET_BYTES);
  });
});

function driver(over: Partial<DesignEvalDriver> = {}): DesignEvalDriver {
  let confirmed = false;
  return {
    createConversation: async () => 'c1',
    send: async () => [{ type: 'card', card: { id: 'card', action: 'generate_design', designKind: 'dashboard' } }],
    confirm: async () => ((confirmed = true), []),
    jobs: async () => ({ jobs: confirmed ? [{ designId: 'd1', status: 'succeeded', errorCode: null }] : [], quota: { design: { used: confirmed ? 1_200 : 200 } } }),
    files: async () => [{ path: 'index.html', bytes: 900 }],
    ...over,
  };
}

const TABLERO = CASES.filter((evalCase) => evalCase.id === 'tablero');
const TIMING = { pollMs: 1, timeoutMs: 20 };

describe('running it (WO-945)', () => {
  test('measures what was delivered and what it cost', async () => {
    const report = await runEvaluation(driver(), TABLERO, TIMING);

    expect(report.cases[0]).toMatchObject({ passed: true, tokens: 1_000, files: 1, bytes: 900 });
    expect(formatReport(report)).toContain('Casos cumplidos: 1/1');
  });

  test('says when nothing was proposed, the job failed or it never ended', async () => {
    const silent = await runEvaluation(driver({ send: async () => [] }), TABLERO, TIMING);
    const failed = await runEvaluation(driver({ jobs: async () => ({ jobs: [{ designId: 'd1', status: 'failed', errorCode: 'validation_failed' }], quota: null }), files: async () => [] }), TABLERO, TIMING);
    const stuck = await runEvaluation(driver({ jobs: async () => ({ jobs: [], quota: null }) }), TABLERO, TIMING);

    expect(silent.cases[0]!.failures).toEqual(['no propuso un diseño']);
    expect(failed.cases[0]!.failures).toEqual(['el trabajo terminó failed (validation_failed)', 'no entregó index.html']);
    expect(stuck.cases[0]!.failures[0]).toContain('no terminó a tiempo');
  });
});
