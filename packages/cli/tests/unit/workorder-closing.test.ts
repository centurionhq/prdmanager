/**
 * WO-839: `wo complete` / `wo archive` options and help. `withContext` is replaced so the real core
 * functions run against an in-memory engine, with no FalkorDB.
 */
import { Command } from 'commander';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ARCHIVE_CATEGORIES } from '@prdm/core';
import { doc, makeTmpDir } from '@prdm/testkit';
import { register } from '../../src/commands/workorders.js';

const writes: Record<string, unknown>[] = [];
const wo = doc('id: WO-001\ntype: WO\ntitle: Work\nstatus: in_progress\nimplements: ["SDD-001"]');

vi.mock('../../src/program.js', () => ({
  withContext: (_deps: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
    const ops = {
      scan: async () => ({ docs: [wo], errors: [], ids: ['WO-001'] }),
      updateDocument: async (_id: string, fields: Record<string, unknown>) => void writes.push(fields),
      refresh: async () => ({ issues: [] }),
    };
    return fn({ engine: { transaction: (run: (o: unknown) => Promise<unknown>) => run(ops) } });
  },
}));

let stdout: string[];
let program: Command;

function quiet(command: Command): void {
  command.exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  command.commands.forEach(quiet);
}

beforeEach(() => {
  writes.length = 0;
  stdout = [];
  program = new Command();
  register(program, { root: makeTmpDir('prdm-wo-closing-'), stdout: (l: string) => void stdout.push(l), stderr: () => undefined });
  quiet(program);
});

const run = (...args: string[]): Promise<unknown> => program.parseAsync(['wo', ...args], { from: 'user' });

function help(name: string): string {
  const command = program.commands[0]?.commands.find((c) => c.name() === name);
  if (!command) throw new Error(`wo ${name} is not registered`);
  return command.helpInformation().replace(/\s+/g, ' ');
}

describe('wo complete (WO-839)', () => {
  test('requires --commit', async () => {
    await expect(run('complete', 'WO-001')).rejects.toThrow(/required option '--commit <sha>'/);
    expect(writes).toEqual([]);
  });

  test('help says the commit is declared, without waiting for CI, and points to "wo archive"', () => {
    const text = help('complete');
    expect(text).toContain('declared commit');
    expect(text).toContain('no CI wait');
    expect(text).toContain('full 40-character sha');
    expect(text).toContain('wo archive');
  });
});

describe('wo archive (WO-839)', () => {
  test('cancels the work order with a category, a reason and an actor', async () => {
    await run('archive', 'WO-001', '--category', 'duplicada', '--reason', 'covered by WO-002', '--as', 'dev:ana');
    expect(writes[0]).toMatchObject({ status: 'archived', archive_category: 'duplicada', archive_reason: 'covered by WO-002', archived_by: 'dev:ana' });
    expect(stdout.join('\n')).toContain('WO-001: archived (duplicada)');
  });

  test.each([
    ['category', ['--reason', 'x', '--as', 'dev:ana'], /required option '--category <category>'/],
    ['reason', ['--category', 'descartada', '--as', 'dev:ana'], /required option '--reason <reason>'/],
  ])('requires a %s', async (_label, options, message) => {
    await expect(run('archive', 'WO-001', ...options)).rejects.toThrow(message);
    expect(writes).toEqual([]);
  });

  test('rejects an unknown category', async () => {
    await expect(run('archive', 'WO-001', '--category', 'otra', '--reason', 'x', '--as', 'dev:ana')).rejects.toThrow(/Allowed choices/);
    expect(writes).toEqual([]);
  });

  test('help says it cancels, explains every category and forbids it when a commit exists', () => {
    const text = help('archive');
    expect(text).toMatch(/cancel/i);
    for (const category of ARCHIVE_CATEGORIES) expect(text).toContain(`${category}:`);
    expect(text).toContain('never when a commit exists');
  });
});
