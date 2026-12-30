/**
 * What hostile markup costs on each side, at a quarter of the largest file and at the whole of it: a ratio
 * well over 4 is more than linear.
 *
 *   cargo build -j 2 --release -p prdm-design-html --example differential
 *   npx tsx --conditions=@prdm/source crates/design-html/differential/hostile.ts
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { assignElementIds } from '../../../packages/server/src/design/element-ids.js';
import { DesignTooComplexError } from '../../../packages/server/src/design/parse.js';
import { sanitizeDesignHtml } from '../../../packages/server/src/design/sanitize.js';

const BINARY = join(import.meta.dirname, '../../../target/release/examples/differential');
const MAX = 1024 * 1024;
const fill = (size: number, one: (n: number) => string, head = ''): string => {
  const parts = [head];
  for (let n = 0, length = head.length; length < size; n += 1) {
    const part = one(n);
    parts.push(part);
    length += part.length;
  }
  return parts.join('');
};

const SHAPES: Record<string, (size: number) => string> = {
  'deep nesting': (s) => fill(s, () => '<div>'),
  'foster parenting': (s) => fill(s, () => '<b>x</b>', '<table>'),
  'table text': (s) => fill(s, () => 'x <!---->', '<table>'),
  'one tag, many attributes': (s) => fill(s, (n) => ` a${n}`, '<div'),
  'one end tag, many attributes': (s) => fill(s, (n) => ` a${n}`, '</div'),
  'repeated attribute': (s) => fill(s, () => ' a=1', '<div'),
  'repeated body': (s) => fill(s, (n) => `<body a${n}>`),
  'unclosed formatting': (s) => fill(s, (n) => `<p><b a=${n}>x</p>`),
  'copied attributes': (s) => fill(s, () => '<p>x', `<b title="${'y'.repeat(100_000)}">`),
  'misnested a': (s) => fill(s, () => '<a><div>'),
  'adoption agency': (s) => fill(s, () => '<b><p></b></p>'),
  'nobr and markers': (s) => fill(s, (n) => `<nobr x=${n}><object>`),
  'end tags at depth': (s) => fill(s, () => '</x>', '<div>'.repeat(500)),
  'stray end p': (s) => fill(s, () => '</p>'),
  'many elements': (s) => fill(s, () => '<br>'),
  'flat spans': (s) => fill(s, () => '<i></i>'),
  'comments': (s) => fill(s, () => '<!---->'),
  'many text pieces': (s) => fill(s, () => 'a ', '<p>'),
  'character references': (s) => fill(s, () => '&amp', '<p>'),
  'bare ampersands': (s) => fill(s, () => '&', '<p>'),
  'less-than signs': (s) => fill(s, () => '<', '<p>'),
  'raw text end tags': (s) => fill(s, () => '</styl', '<style>'),
  'script escapes': (s) => fill(s, () => '<!--<script>', '<script>'),
  'huge attribute': (s) => `<p title="${'&'.repeat(s)}">`,
  'huge comment': (s) => `<!--${'-'.repeat(s)}`,
  'css open urls': (s) => fill(s, () => 'url("', '<style>'),
  'css closed urls': (s) => fill(s, () => 'url(x)', '<style>'),
  'css imports': (s) => fill(s, () => '@import ', '<style>'),
  'css escapes': (s) => fill(s, () => '\\75', '<style>'),
  'css in attribute': (s) => `<p style="${fill(s, () => 'url( ')}">`,
  'carriage returns': (s) => fill(s, () => '\r\n', '<p>'),
  'svg deep': (s) => fill(s, () => '<g>', '<svg>'),
  'templates': (s) => fill(s, () => '<template>'),
  'select options': (s) => fill(s, () => '<option>', '<select>'),
  'headings in buttons': (s) => fill(s, () => '<button><h1>'),
  // Under every limit, where carry-over compares each element with each.
  'twenty thousand alike': () => '<p class="a">same words here</p>'.repeat(19_900),
};

const median = (values: number[]) => values.sort((a, b) => a - b)[1]!;

const rows: Record<string, Record<string, string | number>> = {};
let different = 0;
for (const [name, shape] of Object.entries(SHAPES)) {
  const row: Record<string, string | number> = {};
  for (const [label, size] of [['256k', MAX / 4], ['1M', MAX]] as const) {
    const source = shape(size);
    let served = '';
    row[`node ${label}`] = Math.round(median([0, 1, 2].map(() => {
      const start = performance.now();
      served = sanitizeDesignHtml(source, 'index.html');
      return performance.now() - start;
    })));
    const run = spawnSync(BINARY, { input: `${JSON.stringify({ source, bench: true })}\n`.repeat(3), encoding: 'utf8', timeout: 60_000, maxBuffer: 1 << 29 });
    if (run.status !== 0) {
      row[`rust ${label}`] = `died: ${run.signal ?? run.status}`;
      continue;
    }
    const answers = run.stdout.trim().split('\n').map((line) => JSON.parse(line) as { micros: number; sanitized: string });
    row[`rust ${label}`] = Math.round(median(answers.map((a) => a.micros / 1000)));
    const refused = (html: string) => html.includes('demasiado complejo');
    const rust = answers[0]!.sanitized;
    row.outcome = served === rust ? (refused(rust) ? 'both refuse' : 'same') : refused(rust) ? 'rust refuses' : refused(served) ? 'RUST ACCEPTS' : 'DIFFERENT';
    if (served !== rust) different += 1;
  }
  // Ids written and then carried over to the screen written anew, the other path that walks the whole tree.
  const source = shape(MAX);
  try {
    const start = performance.now();
    const { html } = assignElementIds(source);
    assignElementIds(source, { previous: html });
    row['node ids 1M'] = Math.round(performance.now() - start);
    const run = spawnSync(BINARY, { input: `${JSON.stringify({ source, previous: html })}\n`, encoding: 'utf8', timeout: 60_000, maxBuffer: 1 << 29 });
    row['rust all 1M'] = run.status === 0 ? Math.round((JSON.parse(run.stdout) as { micros: number }).micros / 1000) : `died: ${run.signal ?? run.status}`;
  } catch (error: unknown) {
    if (!(error instanceof DesignTooComplexError)) throw error;
  }
  rows[name] = row;
}
console.table(rows);
console.log(`outputs that differ: ${different}`);
