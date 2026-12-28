import { describe, expect, test } from 'vitest';
import { doc } from '@prdm/testkit';
import type { ParsedDoc } from '../../src/domain/schema.js';
import type { EngineOps, ProjectEngine } from '../../src/engine.js';
import { forbiddenFieldIssues } from '../../src/authoring/forbidden-fields.js';
import { parseDocument } from '../../src/parser/frontmatter.js';
import type { FieldValue } from '../../src/parser/frontmatter-edit.js';
import type { CommitInfo } from '../../src/sync/git.js';
import { CommitNotVerifiedError, completeWorkOrder } from '../../src/workorders/lifecycle.js';

const FULL_SHA = '0123456789abcdef0123456789abcdef01234567';

const sdd = doc('id: SDD-001\ntype: SDD\ntitle: Design\narchitects: ["PRD-001"]');
const wo = doc('id: WO-001\ntype: WO\ntitle: Work\nstatus: in_progress\nimplements: ["SDD-001"]');

const commit = (over: Partial<CommitInfo> = {}): CommitInfo => ({
  sha: FULL_SHA,
  parents: [],
  author: 'a',
  date: '2026-01-01T00:00:00Z',
  subject: 's',
  refs: ['WO-001'],
  files: [],
  ...over,
});

/** Only the four `EngineOps` members `completeWorkOrder` touches; records every frontmatter write. */
function fakeEngine(found: CommitInfo | null) {
  const writes: Record<string, FieldValue>[] = [];
  const ops = {
    scan: () => Promise.resolve({ docs: [sdd, wo], errors: [], ids: ['SDD-001', 'WO-001'] }),
    readCommit: () => Promise.resolve(found),
    updateDocument: (_id: string, fields: Record<string, FieldValue>) => {
      writes.push(fields);
      return Promise.resolve(wo as ParsedDoc);
    },
    refresh: () => Promise.resolve({ issues: [] }),
  } as unknown as EngineOps;
  const engine = { transaction: <T>(fn: (o: EngineOps) => Promise<T>) => fn(ops) } as unknown as ProjectEngine;
  return { engine, writes };
}

describe('completeWorkOrder commit evidence (WO-837)', () => {
  test('rejects completion without a commit sha and writes nothing', async () => {
    const { engine, writes } = fakeEngine(null);
    await expect(completeWorkOrder(engine, 'WO-001')).rejects.toThrow(/commit sha is required/);
    expect(writes).toEqual([]);
  });

  test('records "verificada" for a resolved commit with baseline trust', async () => {
    const { engine, writes } = fakeEngine(commit({ trust: 'baseline' }));
    const result = await completeWorkOrder(engine, 'WO-001', { commitSha: FULL_SHA });
    expect(result.commitEvidence).toBe('verificada');
    expect(writes[0]).toMatchObject({ status: 'done', commit_evidence: 'verificada', resolved_by: [FULL_SHA] });
  });

  test.each([
    ['preview trust', commit({ trust: 'preview' })],
    ['a local git commit, which carries no trust', commit()],
  ])('records "declarada" for a resolved commit with %s', async (_label, found) => {
    const { engine, writes } = fakeEngine(found);
    const result = await completeWorkOrder(engine, 'WO-001', { commitSha: FULL_SHA.slice(0, 12) });
    expect(result.commitEvidence).toBe('declarada');
    expect(result.resolvedBy).toEqual([FULL_SHA]);
    expect(writes[0]).toMatchObject({ commit_evidence: 'declarada' });
  });

  test('rejects a resolved commit that does not reference the work order', async () => {
    const { engine, writes } = fakeEngine(commit({ trust: 'preview', refs: ['WO-999'] }));
    await expect(completeWorkOrder(engine, 'WO-001', { commitSha: FULL_SHA })).rejects.toMatchObject({ name: 'CommitNotVerifiedError', reason: 'missing_refs' });
    expect(writes).toEqual([]);
  });

  test('accepts an unknown full 40-hex sha as "declarada"', async () => {
    const { engine, writes } = fakeEngine(null);
    const result = await completeWorkOrder(engine, 'WO-001', { commitSha: FULL_SHA });
    expect(result).toMatchObject({ status: 'done', commitEvidence: 'declarada', resolvedBy: [FULL_SHA] });
    expect(writes[0]).toMatchObject({ commit_evidence: 'declarada', resolved_by: [FULL_SHA] });
  });

  test('rejects an unknown abbreviated sha, asking for the full one', async () => {
    const { engine, writes } = fakeEngine(null);
    const attempt = completeWorkOrder(engine, 'WO-001', { commitSha: FULL_SHA.slice(0, 39) });
    await expect(attempt).rejects.toBeInstanceOf(CommitNotVerifiedError);
    await expect(completeWorkOrder(engine, 'WO-001', { commitSha: 'abc1234' })).rejects.toThrow(/not found.*full 40-character sha/);
    expect(writes).toEqual([]);
  });
});

describe('commit_evidence frontmatter field (WO-837)', () => {
  const raw = (extra: string) => `---\nid: WO-001\ntype: WO\ntitle: Work\nstatus: done\nimplements: ["SDD-001"]\n${extra}---\nbody\n`;
  const parse = (extra: string) => parseDocument(raw(extra), 'WO-001.md');

  test('is optional, restricted to the two values, and does not change the content hash', () => {
    const without = parse('');
    const withEvidence = parse('commit_evidence: declarada\n');
    if (!without?.ok || !withEvidence?.ok) throw new Error('expected both documents to parse');
    expect(withEvidence.doc.frontmatter).toMatchObject({ commit_evidence: 'declarada' });
    expect(withEvidence.doc.node.contentHash).toBe(without.doc.node.contentHash);
    expect(parse('commit_evidence: otra\n')?.ok).toBe(false);
  });

  test('cannot be set from a draft', () => {
    expect(forbiddenFieldIssues({ commit_evidence: 'verificada' })).toHaveLength(1);
  });
});
