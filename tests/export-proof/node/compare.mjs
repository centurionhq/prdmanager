// Compares out/node with out/rust, file by file. Pictures are compared pixel by pixel; the decks are opened by
// LibreOffice and their pages compared too (no PowerPoint here).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

const OUT = resolve(import.meta.dirname, '../out');
const WORK = join(OUT, 'compare');
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
const tally = {};
const note = (kind, ok, what) => {
  const entry = (tally[kind] ??= { same: 0, total: 0, different: [] });
  entry.total += 1;
  if (ok) entry.same += 1;
  else entry.different.push(what);
};

/** Pages of a PDF (or a PNG) as raw pixels. */
function pages(path, name) {
  const dir = join(WORK, name);
  mkdirSync(dir, { recursive: true });
  execFileSync('pdftoppm', ['-r', '48', path, join(dir, 'p')]);
  return readdirSync(dir).filter((f) => f.endsWith('.ppm')).sort().map((f) => readFileSync(join(dir, f)));
}
/** Share of bytes of two rasters that differ by more than a rounding. */
function distance(a, b) {
  if (a.length !== b.length) return 1;
  let off = 0;
  for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) > 8) off += 1;
  return off / a.length;
}
const entries = (buffer) => new Map(Object.entries(unzipSync(buffer)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, bytes]) => [name, Buffer.from(bytes)]));
const slideFacts = (zip) => [...zip.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort().map((name) => {
  const xml = strFromU8(zip.get(name));
  const all = (pattern) => [...xml.matchAll(pattern)].map((m) => m.slice(1).join(','));
  const number = name.match(/\d+/)[0];
  const notes = zip.get(`ppt/notesSlides/notesSlide${number}.xml`);
  return {
    text: all(/<a:t>([^<]*)<\/a:t>/g),
    boxes: all(/<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g).slice(1),
    runs: all(/<a:rPr lang="en-US"([^>]*?) dirty="0">/g),
    colors: all(/srgbClr val="(\w+)"/g),
    fonts: all(/<a:latin typeface="([^"]*)"/g),
    bullets: all(/<a:(buChar|buAutoNum)([^>]*)\/>/g),
    notes: notes ? [...strFromU8(notes).matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).slice(0, -1).filter(Boolean) : [],
  };
});

const report = [];
for (const design of readdirSync(join(OUT, 'node'), { withFileTypes: true }).filter((e) => e.isDirectory())) {
  for (const file of readdirSync(join(OUT, 'node', design.name))) {
    const [a, b] = ['node', 'rust'].map((side) => join(OUT, side, design.name, file));
    const what = `${design.name}/${file}`;
    const kind = file.replace(/^(desktop|tablet|mobile)\.png$/, 'png').replace(/.*\.(?=(pdf|pptx|webm|tsx|html)$)/, '');
    if (!existsSync(b)) {
      note(kind, false, `${what}: missing in Rust ${existsSync(`${b}.err`) ? readFileSync(`${b}.err`, 'utf8') : ''}`);
      continue;
    }
    const [x, y] = [readFileSync(a), readFileSync(b)];
    if (file.endsWith('.zip')) {
      const [left, right] = [entries(x), entries(y)];
      note(kind, left.size === right.size && [...left].every(([name, content]) => right.get(name)?.equals(content)), what);
    } else if (file.endsWith('.pdf')) {
      const [left, right] = [pages(a, `${what}.node`), pages(b, `${what}.rust`)];
      const worst = left.length === right.length ? Math.max(...left.map((page, i) => distance(page, right[i]))) : 1;
      report.push(`${what}: ${left.length}/${right.length} pages, ${x.length}/${y.length} bytes, worst page differs ${(worst * 100).toFixed(3)}%`);
      note(kind, worst === 0, what);
    } else if (file.endsWith('.pptx')) {
      const [left, right] = [entries(x), entries(y)];
      const [f, g] = [slideFacts(left), slideFacts(right)];
      for (const key of Object.keys(f[0])) note(`pptx ${key}`, JSON.stringify(f.map((s) => s[key])) === JSON.stringify(g.map((s) => s[key])), `${what} ${JSON.stringify(f.map((s) => s[key])).slice(0, 300)} <> ${JSON.stringify(g.map((s) => s[key])).slice(0, 300)}`);
      const pictures = (zip) => [...zip].filter(([n, c]) => n.startsWith('ppt/media/') && c.length > 0).map(([, c]) => c);
      note('pptx backgrounds', pictures(left).every((picture, i) => picture.equals(pictures(right)[i])), what);
      const rendered = [a, b].map((path, i) => {
        const dir = join(WORK, `${design.name}-office-${i}`);
        execFileSync('soffice', [`-env:UserInstallation=file://${WORK}/profile`, '--headless', '--convert-to', 'pdf', '--outdir', dir, path], { stdio: 'ignore' });
        return pages(join(dir, 'deck.pdf'), `${design.name}-office-${i}/pages`);
      });
      const each = rendered[0].map((page, i) => (rendered[1][i] ? (distance(page, rendered[1][i]) * 100).toFixed(3) : 'missing'));
      report.push(`${what}: LibreOffice pages ${rendered[0].length}/${rendered[1].length}, difference per slide %: ${each.join(' ')}; ${x.length}/${y.length} bytes`);
    } else if (file.endsWith('.webm')) {
      const count = (buffer) => { let n = 0; for (let i = 0; i < buffer.length - 1; i += 1) if (buffer[i] === 0xa3 && buffer[i + 1] & 0x80 || buffer[i] === 0xa3 && buffer[i + 1] & 0x40) n += 1; return n; };
      report.push(`${what}: ${x.length}/${y.length} bytes, identical=${x.equals(y)}, block markers ${count(x)}/${count(y)}`);
      note(kind, x.equals(y), what);
    } else if (!file.endsWith('.err') && file !== 'metrics.json') {
      note(kind, x.equals(y), what);
    }
  }
}
for (const [kind, { same, total, different }] of Object.entries(tally)) console.log(`${kind}: ${same}/${total} identical`, different.length ? different.slice(0, 4) : '');
console.log(report.join('\n'));
