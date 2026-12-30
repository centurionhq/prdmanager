/**
 * WO-1301 (SDD-178): what generating work orders and publishing statuses answer, for the Rust port in
 * `crates/server/src/rules/`. Generated like core's `rust-shared.test.ts`:
 *
 *   UPDATE_RUST_SHARED=1 npx vitest run --project unit-node rust-shared
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { generateWorkOrders, parseDocument, slugify, type ProjectEngine } from '@prdm/core';
import { publishedStatus } from '../../src/documents/publish-validation.js';

const doc = (id: string, fields: string[] = [], body = '') =>
  `---\nid: ${id}\ntype: ${id.split('-')[0]}\ntitle: "Título de ${id}"\n${fields.map((f) => `${f}\n`).join('')}---\n\n${body}\n`;

const parse = (content: string) => {
  const result = parseDocument(content, 'docs/x.md');
  if (!result?.ok) throw new Error(`${content}: ${result ? result.error : 'no frontmatter'}`);
  return result.doc;
};

/** Every character that loses its marks and becomes ASCII, which is what a slug keeps. */
const ACCENTED = Array.from({ length: 0x2f800 }, (_, code) => String.fromCodePoint(code)).filter(
  (char) => char > '\x7f' && /^[a-z0-9]+$/i.test(char.normalize('NFD').replace(/[̀-ͯ]/g, '')),
);

const TASKS = [
  '## Tareas',
  '',
  '- [ ] Cambiar `src/auth/login.ts` y su test',
  'paths: src/auth/login.ts , src/auth/login.test.ts',
  '- [x] Ajustar la puerta en server.rs',
  '* [ ] Revisar el proxy: "comillas", \\barra\\ y\ttab',
  '- [ ] Documentar proxy-settings y archivos src/**/*.sql',
  '  - [ ] Nada que ver con nadie',
  'PATHS:   ./docs/a.md,, ',
  '- [ ] ya generada',
  '- [ ] Repetida',
  '- [ ]   Repetida',
  `- [ ] ${'Muy larga 😀 '.repeat(30)}`,
  '- [ ] ¡¿!?',
  '- [ ] a\u2028b',
  '- [ ]',
  'paths: perdido',
  '## Otra',
  '- [ ] fuera de la sección',
].join('\n');

const PATHS = 'impacts_paths: ["./src/auth/login.ts", "src/proxy.rs", "crates/server.rs", "src/**/*.sql", "docs/proxy-settings.md", "src/proxy.rs", "a/re.ts"]';

const FEATURE = doc('BC-001', ['status: approved', 'justified_by: [FB-001]'], '## Problema\n\n## Impacto esperado\n\n## Métrica de éxito\n\n## Costo estimado');
const FEEDBACK = doc('FB-001', ['source: call', 'informs: [BC-001]']);
const blueprint = (body: string, fields = [PATHS]) => doc('SDD-001', ['architects: [BC-001]', 'tags: [uno, "dos tres"]', ...fields], body);

const existing = (sourceTask: string) => doc('WO-007', ['implements: [SDD-001]', `source_task: ${sourceTask}`]);

interface Case {
  name: string;
  blueprintId: string;
  contents: string[];
  reservedIds?: string[];
  grandfathered?: { id: string; hash: string }[];
}

async function run({ blueprintId, contents, reservedIds = [], grandfathered = [] }: Case) {
  const docs = contents.map(parse);
  const written: { path: string; content: string }[] = [];
  const ops = {
    config: { docsDir: 'docs', folders: { WO: 'docs/work-orders' }, lifecycle: { grandfathered } },
    scan: async () => ({ docs, ids: reservedIds, errors: [] }),
    createDocument: async (path: string, content: string) => void written.push({ path, content }),
    refresh: async () => ({}),
  };
  const engine = { transaction: async (work: (o: typeof ops) => unknown) => work(ops) } as unknown as ProjectEngine;
  const input = { docs, reservedIds, grandfathered };
  try {
    const { created, skipped } = await generateWorkOrders(engine, blueprintId);
    return { ...input, skipped, created: created.map((wo, i) => ({ ...wo, content: written[i]!.content })) };
  } catch (err) {
    return { ...input, error: (err as Error).message };
  }
}

test('crates/server/shared/workorders.json is what this code says', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-15T23:59:59.000Z') });
  const first = await run({ name: '', blueprintId: 'SDD-001', contents: [FEEDBACK, FEATURE, blueprint('## Tareas\n\n- [ ] ya generada')] });
  const known = /source_task: "(\w+)"/.exec(('created' in first ? first.created[0]!.content : ''))![1]!;

  const cases: Case[] = [
    { name: 'every kind of task', blueprintId: 'SDD-001', contents: [FEEDBACK, FEATURE, blueprint(TASKS), existing(known)], reservedIds: ['WO-012', 'SDD-099', 'WO-x'] },
    { name: 'all generated already', blueprintId: 'SDD-001', contents: [FEEDBACK, FEATURE, blueprint('## Tasks\n\n- [ ] ya generada'), existing(known)] },
    { name: 'governs, under ADR', blueprintId: 'ADR-001', contents: [FEEDBACK, FEATURE, doc('ADR-001', ['architects: [BC-001]', 'governs: [a.ts]'], '## tasks\n* [X] hecha en a')] },
    { name: 'without paths nor tasks', blueprintId: 'SDD-001', contents: [FEEDBACK, FEATURE, blueprint('nada', [])] },
    { name: 'grandfathered without tasks', blueprintId: 'SDD-001', contents: [blueprint('nada', [])], grandfathered: [{ id: 'SDD-001', hash: parse(blueprint('nada', [])).node.contentHash }] },
    { name: 'not found', blueprintId: 'SDD-009', contents: [FEATURE] },
    { name: 'not a blueprint', blueprintId: 'BC-001', contents: [FEATURE] },
  ];

  const statuses = ['MRD', 'PRD', 'FR', 'BC', 'SDD', 'ADR', 'ART', 'FB'] as const;
  const built = {
    today: '2026-03-15',
    generate: await Promise.all(cases.map(async (c) => ({ name: c.name, blueprintId: c.blueprintId, ...(await run(c)) }))),
    publishedStatus: statuses.flatMap((kind) => [undefined, null, 'draft', 'triaged'].map((current) => ({ kind, current, status: publishedStatus(kind, current as string | undefined) }))),
    slugs: [ACCENTED.join(''), ...ACCENTED.map((c) => `a ${c} b`).slice(0, 40), 'Ñandú: ¿qué\u0301 hay?', '---', '', `${'ab '.repeat(30)}`, 'İstanbul \u212a \u2260 ﬁ ½ ①'].map((text) => ({ text, slug: slugify(text) })),
    accented: ACCENTED.map((c) => [c, c.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()]),
  };
  vi.useRealTimers();

  const file = new URL('../../../../crates/server/shared/workorders.json', import.meta.url);
  const text = `${JSON.stringify(built, null, 1)}\n`;
  if (process.env.UPDATE_RUST_SHARED === '1') writeFileSync(file, text);
  expect(readFileSync(file, 'utf8')).toBe(text);
});
