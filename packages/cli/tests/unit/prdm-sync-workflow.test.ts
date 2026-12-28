import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { describe, expect, test } from 'vitest';

const WORKFLOW_PATH = resolve(import.meta.dirname, '../../../../.github/workflows/prdm-sync.yml');

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  ['working-directory']?: string;
}

function loadWorkflow(): { permissions?: Record<string, unknown>; jobs: Record<string, { steps: WorkflowStep[] }> } {
  const src = readFileSync(WORKFLOW_PATH, 'utf8');
  const doc = parseDocument(src, { strict: true });
  expect(doc.errors).toEqual([]);
  return doc.toJS() as { permissions?: Record<string, unknown>; jobs: Record<string, { steps: WorkflowStep[] }> };
}

describe('prdm-sync.yml verifies build and tests without reporting to the prdm server', () => {
  test('the workflow is syntactically valid YAML', () => {
    expect(() => loadWorkflow()).not.toThrow();
  });

  test('grants read-only contents and no id-token (CI no longer reports to the prdm server, so it needs no OIDC token)', () => {
    const workflow = loadWorkflow();
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  test('runs build/typecheck/test:unit against the head checkout, with no separate range-base checkout or rebuild', () => {
    const { jobs } = loadWorkflow();
    const steps = jobs['sync-check']?.steps ?? [];
    expect(steps.some((s) => s.uses === 'actions/checkout@v4' && s.with?.path === 'prdm-base')).toBe(false);

    const runs = steps.filter((s) => typeof s.run === 'string').map((s) => s.run as string);
    expect(runs.some((r) => r === 'npm run build')).toBe(true);
    expect(runs.some((r) => r === 'npm run typecheck')).toBe(true);
    expect(runs.some((r) => r === 'npm run test:unit')).toBe(true);
    expect(runs.some((r) => r.includes('db migrate'))).toBe(false);
    expect(runs.some((r) => r.includes('check commits --range'))).toBe(false);
  });

  test('WO-844: no job runs sync --check (completing a Work Order declares a commit sha and never waits for CI)', () => {
    const { jobs } = loadWorkflow();
    const runs = Object.values(jobs).flatMap((job) => job.steps.map((s) => s.run ?? ''));
    expect(runs.some((r) => r.includes('sync --check'))).toBe(false);
  });

  test('keeps the npm audit job', () => {
    const { jobs } = loadWorkflow();
    const runs = (jobs['npm-audit']?.steps ?? []).map((s) => s.run ?? '');
    expect(runs.some((r) => r.startsWith('npm audit'))).toBe(true);
  });
});
