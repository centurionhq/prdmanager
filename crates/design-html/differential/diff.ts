/**
 * The differential of the design HTML (WO-1361): the product's TypeScript (parse5) against the Rust library,
 * over the repo's own screens, variations of them and random markup. `cargo test -p prdm-design-html` runs a
 * small one; a longer one:
 *
 *   cargo build -j 2 --release -p prdm-design-html --example differential
 *   npx tsx --conditions=@prdm/source crates/design-html/differential/diff.ts target/release/examples/differential [soup=4000] [mutants=1500] [seed=1] [step=1]
 *
 * `step` takes one of every so many of the repo's screens.
 *
 * It fails when Rust panics, serves something unsafe, serves something Node would not, or differs at all on the
 * repo's screens and the hand-written cases. Differences over broken markup are only counted.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DefaultTreeAdapterTypes } from 'parse5';
import { parseDesignHtml } from '../../../packages/server/src/design/parse.js';
import { HTML_ELEMENTS, SVG_ELEMENTS, TOO_COMPLEX } from '../../../packages/server/src/design/sanitize.js';
import { cssSoup, deckSource, embedded, lintScreen, mutate, pick, random, realCases, seed, soupCase, VALUES_OF_TOKENS, type Case } from './corpus.js';
import { designExpected, ids, newIds, screenCase, type DesignCase } from './node-side.js';

type Node = DefaultTreeAdapterTypes.ChildNode;

const BINARY = process.argv[2];
if (!BINARY) throw new Error('usage: diff.ts <binary> [soup] [mutants] [seed]');
const [SOUP = 4000, MUTANTS = 1500, SEED = 1, STEP = 1] = process.argv.slice(3).map(Number);
seed(SEED);

/** The groups that are not random: there, Rust and Node have to say exactly the same. */
const EXACT = new Set(['repo', 'repo-crlf', 'malicious', 'embedded']);

/** What the served page may hold, checked by reading it the way a browser would: with parse5. */
function violations(html: string): string[] {
  const found: string[] = [];
  const css = (value: string) => {
    for (const [, target] of value.matchAll(/url\(\s*["']?([^"')]*)/gi)) if (target && !/^(#|data:(image|font)\/)/i.test(target)) found.push(`url ${target.slice(0, 40)}`);
    if (/@import\b|image-set\(/i.test(value)) found.push('css fetch');
  };
  const visit = (node: Node): void => {
    if (node.nodeName === '#comment') found.push('comment');
    if (!('tagName' in node)) return;
    const svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    const known = svg ? SVG_ELEMENTS.has(node.tagName) : node.namespaceURI === 'http://www.w3.org/1999/xhtml' && (HTML_ELEMENTS.has(node.tagName) || node.tagName === 'meta');
    if (!known) found.push(`element ${node.namespaceURI.slice(-6)} ${node.tagName}`);
    for (const { name, value, prefix } of node.attrs) {
      // A namespace declaration names a namespace; nothing reads it as CSS or loads it.
      if (prefix === 'xmlns') continue;
      if (/^on/i.test(name) || /^(srcdoc|srcset|action|formaction|http-equiv|ping|background)$/.test(name)) found.push(`attribute ${name}`);
      if (name === 'href' && !/^#/.test(value.trim())) found.push(`href ${value.slice(0, 40)}`);
      if (name === 'src' && !/^data:(image|font)\//i.test(value)) found.push(`src ${value.slice(0, 40)}`);
      if (name === 'style' || (svg && !name.startsWith('data-'))) css(value);
    }
    if (node.tagName === 'style') css(node.childNodes.map((child) => ('value' in child ? child.value : '')).join(''));
    node.childNodes.forEach(visit);
  };
  parseDesignHtml(html).childNodes.forEach((node) => visit(node as Node));
  return found;
}

/** Every element, attribute and piece of text of a page. */
function inventory(html: string): string[] {
  const found: string[] = [];
  const visit = (node: Node, parent: string): void => {
    if ('value' in node) found.push(...node.value.split(/\s+/).filter(Boolean).map((word) => `${parent} text ${word}`));
    if (!('tagName' in node)) return;
    const name = `${node.namespaceURI.slice(-6)} ${node.tagName}`;
    found.push(name, ...node.attrs.map((a) => `${name} ${a.prefix ?? ''}:${a.name}=${a.value}`));
    for (const child of node.childNodes) visit(child, name);
  };
  for (const node of parseDesignHtml(html).childNodes) visit(node as Node, '');
  return found;
}

/** Whether what Rust serves holds nothing that what Node serves does not: the barrier may only be stricter. */
function stricter(rust: string | null, node: string | null): boolean {
  if (rust === null || rust === TOO_COMPLEX) return true;
  if (node === null) return false;
  const left = new Map<string, number>();
  for (const entry of inventory(node)) left.set(entry, (left.get(entry) ?? 0) + 1);
  return inventory(rust).every((entry) => {
    const times = left.get(entry) ?? 0;
    left.set(entry, times - 1);
    return times > 0;
  });
}

function ask(requests: unknown[]): Record<string, unknown>[] {
  const run = spawnSync(BINARY!, { input: requests.map((request) => JSON.stringify(request)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`rust exited with ${run.status ?? run.signal}: ${run.stderr.slice(0, 2000)}`);
  return run.stdout.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Keys in any order: the two sides build their objects each its own way. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

const tallies = new Map<string, { cases: number; patches: number; differ: Record<string, number> }>();
const failures = new Map<string, unknown[]>();
/** By kind: how many both sides applied, both refused, only Node applied, only Rust applied, and differ. */
const outcomes: Record<string, Record<'applied' | 'refused' | 'rustStricter' | 'rustLooser' | 'differ', number>> = {};

const fail = (kind: string, detail: unknown) => {
  const list = failures.get(kind) ?? [];
  failures.set(kind, list);
  list.push(detail);
};

function count(group: string, patches: number) {
  const tally = tallies.get(group) ?? { cases: 0, patches: 0, differ: {} };
  tallies.set(group, tally);
  tally.cases += 1;
  tally.patches += patches;
  return tally;
}

function compareChecks(group: string, name: string, tally: { differ: Record<string, number> }, rust: Record<string, unknown>, node: Record<string, unknown>, exact: boolean, input: unknown): void {
  for (const check of Object.keys(node)) {
    const [mine, theirs] = [canonical(node[check]), canonical(rust[check])];
    if (mine === theirs) continue;
    tally.differ[check] = (tally.differ[check] ?? 0) + 1;
    let from = 0;
    while (mine[from] === theirs?.[from]) from += 1;
    const around = (text?: string) => text?.slice(Math.max(0, from - 200), from + 400);
    const detail = { group, name, check, input, node: around(mine), rust: around(theirs) };
    if (exact) fail(`differs ${check}`, detail);
    if ((check === 'sanitized' || check === 'svg') && !stricter(rust[check] as string | null, node[check] as string | null)) fail(`looser ${check}`, detail);
  }
}

function compare(batch: Case[]): void {
  const asked = batch.map(screenCase);
  const answers = ask(asked.map((a) => a.request));
  batch.forEach((c, at) => {
    const { expected, patches } = asked[at]!;
    const rust = answers[at]!;
    const tally = count(c.group, patches.length);
    if (rust.panic) return fail('panic', c);
    const theirs = (rust.patches as { html?: string; code?: string; unreadable?: string }[]).map((p, i) => (p.html === undefined ? p : { html: newIds(patches[i]!.source, p.html) }));
    expected.patches.forEach((mine, i) => {
      const other = theirs[i]!;
      const kind = String(patches[i]!.patch.kind);
      const row = (outcomes[kind] ??= { applied: 0, refused: 0, rustStricter: 0, rustLooser: 0, differ: 0 });
      if (other.unreadable !== undefined) fail('unreadable patch', { patch: patches[i]!.patch, error: other.unreadable });
      const same = canonical(mine) === canonical(other);
      if ('html' in mine) row[same ? 'applied' : other.html === undefined ? 'rustStricter' : 'differ'] += 1;
      else row[same ? 'refused' : other.html !== undefined ? 'rustLooser' : 'differ'] += 1;
    });
    compareChecks(c.group, c.name, tally, { ...rust, patches: theirs }, expected, EXACT.has(c.group), c.source.slice(0, 1500));
    if (violations(rust.sanitized as string).length > 0) fail('unsafe', { name: c.name, source: c.source.slice(0, 1500), found: violations(rust.sanitized as string) });
  });
}

/** Text functions over CSS and copy: no parser to disagree about, so nothing may differ. */
function compareDesigns(amount: number): void {
  const cases = Array.from({ length: amount }, (): DesignCase => {
    const variables = () => Array.from({ length: random(4) }, () => `${pick(['--x', '--accent', '--y'])}: ${pick(VALUES_OF_TOKENS)}`).join(';');
    const files = [
      { path: 'index.html', content: `<link rel="stylesheet" href="s.css"><style>:root{${variables()}}.a{color:var(--x);font-size:${pick(['12px', '2em', '150%', '1.2.3px'])}}div p{background:${pick(VALUES_OF_TOKENS)}}${cssSoup()}</style><p style="color:${pick(VALUES_OF_TOKENS)}" fill="${pick(VALUES_OF_TOKENS)}">x</p><h2 class="a" data-cn-id="h">t<div style="background:var(--accent, #777)"><p style="color:#888;font-weight:${pick(['bold', '700', '100', ''])}">y</p></div></h2>${lintScreen()}` },
      { path: 's.css', content: random(2) === 0 ? `:root { ${variables()} } ${cssSoup()}` : cssSoup() },
      { path: 'a/b.html', content: lintScreen() },
    ];
    return {
      files,
      changes: random(4) === 0 ? [] : [{ name: pick(['--x', '--accent', '--y', '--none']), value: pick(VALUES_OF_TOKENS) }],
      allowed: pick([[], ['255,255,255', '0,0,0'], ['99,102,241']]),
      values: Array.from({ length: 6 }, () => pick([...VALUES_OF_TOKENS, 'calc(1px + var(--a))', 'clamp(1rem, 2vw, 3rem)', "'A B', serif", 'color-mix(in oklab, red 10%, #fff)', 'color-mix(in srgb, red, blue, red)', 'rgb(0 0 0 / 50%)', 'inset 0 0 0 1px var(--c)', '-.5em', 'min(1px,(2px))'])),
      subjects: { tags: ['html', 'body', 'p', 'div'], classes: ['a'], ids: ['b'] },
    };
  });
  const answers = ask(cases);
  cases.forEach((c, at) => {
    const rust = answers[at]!;
    const tally = count('css', 0);
    if (rust.panic) return fail('panic', c);
    compareChecks('css', `css-${at}`, tally, rust, designExpected(c), true, c);
  });
}

const real = realCases().filter((c, at) => c.group === 'malicious' || at % STEP === 0);
const inSlices = (cases: Case[], size: number) => {
  for (let at = 0; at < cases.length; at += size) compare(cases.slice(at, at + size));
};
compare(embedded);
inSlices(real, 10);
inSlices(
  real.flatMap((c): Case[] => [
    { ...c, group: 'repo-crlf', name: `${c.name} (crlf)`, source: c.source.replace(/\r?\n/g, '\r\n') },
    // The screen written anew over itself with its ids: what carry-over is for.
    { ...c, group: 'repo-rewrite', name: `${c.name} (rewrite)`, previous: ids(c.source)?.html, source: mutate(c.source) },
  ]),
  10,
);
const small = real.filter((c) => c.source.length < 40_000);
inSlices(
  Array.from({ length: MUTANTS }, (_, at): Case => {
    const base = pick(small);
    return { ...base, group: 'mutant', name: `${base.name} #${at}`, previous: ids(base.source)?.html, source: mutate(base.source) };
  }),
  20,
);
inSlices(
  Array.from({ length: Math.ceil(MUTANTS / 4) }, (_, at): Case => ({ group: 'deck', name: `deck-${at}`, source: deckSource(), path: 'index.html', resources: {}, images: {} })),
  50,
);
for (let at = 0; at < SOUP; at += 500) compare(Array.from({ length: Math.min(500, SOUP - at) }, (_, n) => soupCase(at + n)));
compareDesigns(SOUP);

console.table(Object.fromEntries([...tallies].map(([group, { cases, patches, differ }]) => [group, { cases, asked: patches, ...differ }])));
console.table(outcomes);
if (failures.size > 0) {
  const report = join(mkdtempSync(join(tmpdir(), 'design-diff-')), 'report.json');
  writeFileSync(report, JSON.stringify(Object.fromEntries([...failures].map(([kind, all]) => [kind, all.slice(0, 10)])), null, 2));
  console.error(`FAILED: ${[...failures].map(([kind, all]) => `${kind}=${all.length}`).join(', ')}\nexamples: ${report}`);
  process.exitCode = 1;
}
