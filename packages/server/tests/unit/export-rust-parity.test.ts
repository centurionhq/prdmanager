/**
 * PRD-050 R6 (WO-1362): the exports in Rust (`crates/export`) give what Node gives. This writes down what
 * Node's modules make of a set of designs and fails when that no longer is what the committed file says;
 * `cargo test` (`crates/export/tests/parity.rs`) holds Rust to the same file. After a change on the Node side:
 * `UPDATE_PARITY=1 npx vitest run export-rust-parity`, then `cargo test -p prdm-export`.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from 'vitest';
import { isTokenValue, type DesignTokens } from '@prdm/contracts';
import { exportDesignPng } from '../../src/export/export-job.js';
import { exportDesignHandoff } from '../../src/export/handoff.js';
import { entryScreen, exportDesignHtml, standaloneScreen } from '../../src/export/html.js';
import { exportDesignMarkdown } from '../../src/export/markdown.js';
import { exportDesignPdf } from '../../src/export/pdf.js';
import { exportDesignPptx } from '../../src/export/pptx.js';
import { exportDesignReact } from '../../src/export/react.js';
import { exportDesignZip } from '../../src/export/zip.js';
import type { RenderService } from '../../src/render/service.js';

const ROOT = resolve(import.meta.dirname, '../../../..');
const GOLDEN = join(ROOT, 'crates/export/tests/fixtures/parity.json');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const TOKENS: DesignTokens = {
  color: { light: { '--color-brand': '#0a7', '--color-ink': 'color-mix(in srgb, #000 80%, white)' }, dark: { '--color-brand': 'rgb(10 170 119 / 90%)' } },
  typography: { '--font-body': '"Liberation Sans", sans-serif', '--text-lg': 'clamp(1rem, 2vw, 2rem)' },
  spacing: { '--space-2': '8px 16px' },
  radius: {},
  shadow: { '--elev-1': '0 1px 2px rgba(0, 0, 0, .2), inset 0 0 4px 1px var(--color-brand)' },
};

const run = (text: string, more: object = {}) => ({ text, font: 'Liberation Sans', size: 24, color: '102030', bold: false, italic: false, underline: false, breakLine: false, ...more });
const box = (runs: object[], more: object = {}) => ({ x: 80.3, y: 100.5, w: 640.25, h: 36, align: 'left', lineHeight: 36, bullet: 'none', number: 1, runs, ...more });
/** What the in-page script would answer, the same for both sides. */
const LAYOUT_SLIDE = {
  boxes: [
    box([run(`Primera & <única> "x" 'y'`, { bold: true, size: 48 }), run(' cursiva', { italic: true, underline: true, breakLine: true }), run('otra línea')]),
    box([run('Uno')], { bullet: 'bullet', align: 'center', lineHeight: 0 }),
    box([run('Segundo', { font: 'Mal<a"> fuente!' })], { bullet: 'number', number: 2, align: 'right', x: -3.5 }),
    box([run('Justificado')], { align: 'justify' }),
  ],
  flat: { dibujo: 1, imagen: 2, control: 0, texto: 3 },
};

interface Design {
  name: string;
  title: string;
  deck: boolean;
  files: Record<string, string>;
  images: Record<string, string>;
  tokensCss: string | null;
  tokens: DesignTokens | null;
  layout: unknown;
}

const design = (name: string, files: Record<string, string>, more: Partial<Design> = {}): Design => ({
  name, title: `Diseño «${name}» de prueba`, deck: false, files, images: {}, tokensCss: null, tokens: null, layout: null, ...more,
});

function designs(): Design[] {
  const own = (name: string) => read(`tests/export-proof/fixtures/${name}`);
  const slides = (html: string) => ({ slides: Array.from({ length: html.match(/<section class="slide/g)!.length }, () => LAYOUT_SLIDE) });
  const deck = own('deck.html');
  const reference = read('packages/server/tests/unit/fixtures/deck/reference.html');
  const malicious = 'packages/server/tests/fixtures/malicious-design';
  return [
    design('deck', { 'index.html': deck }, { deck: true, images: { 'assets/dot.png': PIXEL }, tokensCss: ':root{--brand:#0a7}', tokens: TOKENS, layout: slides(deck) }),
    design('deck-reference', { 'index.html': reference }, { deck: true, layout: slides(reference) }),
    design('multi', {
      'index.html': own('multi.html'),
      'styles/site.css': '@import url(https://evil.test/a.css); h1{color:#0a7;background:u\\72l(https://evil.test/p)} .x{background:url("#g")}',
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>x()</script><title>a&nbsp;<b>b</b></title><circle cx="20" cy="20" r="18" fill="#07a" onclick="x()"/></svg>',
      'broken.svg': '<p>not a drawing</p>',
      'about.html': '<!doctype html><title>About</title><a href="index.html">back</a>',
    }, { images: { 'assets/dot.png': PIXEL } }),
    design('animation', { 'index.html': own('animation.html') }),
    design('bad-name', { 'index.html': '<p>x</p>', 'con.md': 'x' }),
    design('no-screen', { 'a.css': 'p{}' }),
    ...readdirSync(join(ROOT, malicious)).filter((n) => n.endsWith('.html')).sort().map((n) => design(`malicious-${n.slice(0, -5)}`, { 'index.html': read(`${malicious}/${n}`) })),
  ];
}

/** Tag soup from a fixed seed: the sanitizer and the serializer against parse5. */
function soups(): string[] {
  let seed = 1362;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pieces = ['<div>', '</div>', '<p>', '</p>', '<table>', '</table>', '<tr>', '<td>', '<b style="a:url(x)">', '</b>', '<i>', '<a href="x.html">', '</a>', '<svg viewBox="0 0 1 1">', '</svg>', '<use xlink:href="#a"/>', '<animate attributeName="href" to="javascript:1"/>', '<math><mi>', '</math>', '<foreignObject>', '<template>', '</template>', '<noscript>', '<style>a{b:url(http://e.test)}@import "x";</style>', '<script>1<2</script>', '<!-- c -->', 'texto & <', '>', '"', '&nbsp;', '\r\n', '\u0000', 'ñ€😀', '<img src="assets/dot.png" alt="a<b>&quot;">', '<input value="<x>" onfocus=x()>', '<select><option>', '</select>', '<meta http-equiv="refresh" content="0;url=http://e.test">', '<link rel="stylesheet" href="s.css">', '<body class="a" onload=x()>', '<head>', '</head>', '<form action="http://e.test">', '<textarea>', '</textarea>', '<title>', '<ul><li>', '<iframe src="http://e.test">', '<plaintext>', '<xmp>', '<frameset>', '<image src="x">', '</br>', '<caption>', '<pre>\n\n', '<aside class="notes">', '</aside>', '<nobr>', '<object>'];
  return Array.from({ length: 300 }, () => {
    let html = random(2) ? '<!DOCTYPE html>' : '';
    for (let n = 1 + random(30); n > 0; n -= 1) html += pieces[random(pieces.length)];
    return html;
  });
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** A renderer that draws nothing and keeps what it was given. */
function recorder(layout: unknown) {
  const drawn: string[] = [];
  const keep = (kind: string, html: string) => {
    const nonce = /'nonce-([^']+)'/.exec(html)?.[1];
    drawn.push(`${kind} ${sha(nonce ? html.replaceAll(nonce, 'NONCE') : html)}`);
    return nonce;
  };
  const renderer = {
    png: async ({ html, width, height }: { html: string; width: number; height: number }) => (keep(`png ${width}x${height}`, html), Buffer.from('png')),
    pdf: async ({ html }: { html: string }) => (keep('pdf', html), Buffer.from('pdf')),
    video: async ({ html }: { html: string }) => (keep('video', html), Buffer.from('webm')),
    dom: async ({ html }: { html: string }) => {
      const nonce = keep('dom', html);
      return `<html><script id="${nonce}" type="application/json">${JSON.stringify(layout).replace(/</g, '\\u003c')}</script></html>`;
    },
  } as unknown as RenderService;
  return { renderer, drawn };
}

const entries = (content: Buffer) =>
  Object.fromEntries(Object.entries(unzipSync(content)).map(([name, bytes]) => [name, /\.(png|jpg|gif|webp)$/.test(name) ? Buffer.from(bytes).toString('base64') : Buffer.from(bytes).toString('utf8')]));

/** What a reader of the deck sees, not how the file is wrapped. */
function slideFacts(content: Buffer) {
  const zip = unzipSync(content);
  const all = (xml: string, pattern: RegExp) => [...xml.matchAll(pattern)].map((m) => m.slice(1).join(','));
  return Object.keys(zip).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort().map((name) => {
    const xml = strFromU8(zip[name]!);
    const notes = zip[name.replace('slides/slide', 'notesSlides/notesSlide')];
    return {
      text: all(xml, /<a:t>([^<]*)<\/a:t>/g),
      boxes: all(xml, /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g).slice(1),
      runs: all(xml, /<a:rPr lang="en-US"([^>]*?) dirty="0">/g),
      colors: all(xml, /srgbClr val="(\w+)"/g),
      fonts: all(xml, /<a:latin typeface="([^"]*)"/g),
      bullets: all(xml, /<a:(buChar|buAutoNum)([^>]*)\/>/g),
      spacing: [...new Set(all(xml, /<a:spcPts val="(\d+)"/g))],
      notes: notes ? all(strFromU8(notes), /<a:t>([^<]*)<\/a:t>/g).slice(0, -1).filter(Boolean) : [],
    };
  });
}

async function made(make: () => Promise<object> | object): Promise<object> {
  try {
    return await make();
  } catch (error: unknown) {
    return { error: String((error as { code?: string }).code) };
  }
}

async function exportsOf(d: Design): Promise<Record<string, object>> {
  const files = new Map(Object.entries(d.files));
  const images = new Map(Object.entries(d.images));
  const source = { files, images, tokensCss: d.tokensCss, kind: d.deck ? ('deck' as const) : ('web_prototype' as const) };
  const drawing = async (kind: string, work: (renderer: RenderService) => Promise<{ notes: string[]; content: Buffer }>) => {
    const { renderer, drawn } = recorder(d.layout);
    const { notes, content } = await work(renderer);
    return { notes, drawn, ...(kind === 'pptx' ? { slides: slideFacts(content) } : {}) };
  };
  const png = (viewport: 'desktop' | 'mobile') =>
    made(() => drawing('png', (renderer) => exportDesignPng(renderer, { format: 'png', viewport }, { ...source, design: { title: d.title, kind: source.kind } })));
  return {
    html: await made(() => {
      const { content, notes } = exportDesignHtml(files, images, d.tokensCss, d.deck);
      return { content, notes };
    }),
    react: await made(() => exportDesignReact(files, d.title, images, d.tokensCss, d.deck)),
    zip: await made(async () => {
      const { content, notes } = await exportDesignZip(files, images, d.tokensCss, d.deck);
      return { entries: entries(content), notes };
    }),
    handoff: await made(async () => {
      const { content, notes } = await exportDesignHandoff({ title: d.title, revision: 3, section: 'Alcance [1]', files, images, tokensCss: d.tokensCss, tokens: d.tokens, deck: d.deck });
      return { entries: entries(content), notes };
    }),
    pdf: await made(() => drawing('pdf', (renderer) => exportDesignPdf(renderer, source))),
    png: await png('desktop'),
    png_mobile: await png('mobile'),
    ...(d.deck ? { pptx: await made(() => drawing('pptx', (renderer) => exportDesignPptx(renderer, source, d.title))) } : {}),
    webm: await made(() =>
      drawing('webm', async (renderer) => {
        const screen = entryScreen(files);
        const content = await renderer.video({ html: standaloneScreen(files, screen, images, d.tokensCss, d.deck) });
        return { content, notes: [`Se grabó ${screen} a 1280×720.`] };
      }),
    ),
  };
}

function markdownCases() {
  const related = [{ title: 'Panel `uno` <b>', kind: 'web_prototype', sectionAnchor: 'el alcance`x', revision: 2, files: ['index.html', 'a.css'] }, { title: ' Dos\n# ', kind: 'deck', sectionAnchor: null, revision: 1, files: [] }];
  return [
    { document: { title: 'Doc', markdown: '---\nid: x\n---\n\n# Hola\n\ntexto\n' }, designs: related },
    { document: { title: 'Solo [título]', markdown: '---\r\na: 1\r\n---' }, designs: related.slice(1) },
    { document: { title: 'Doc', markdown: '  sin frente  ' }, designs: [] },
  ].map((c) => ({ ...c, expected: exportDesignMarkdown(c.document, c.designs) }));
}

function tokenCases() {
  const values = ['#0a7', '#0a7z', 'red', 'RED', 'var(--a)', 'rgb(1, 2, 3)', 'rgb()', 'url(x)', 'color-mix(in srgb, red 10%, blue)', 'color-mix(in srgb, red, blue, red)', '0', '12', '12px', '-.5rem', '1px 2px', 'calc(1px + var(--a))', 'calc(calc(calc(calc(calc(1px)))))', 'clamp(1rem, 2vw, 3rem)', '"A B", serif', "'x;', serif", 'none', '0 0 1px red', 'inset 1px 1px', '1px red', 'a}b', 'a/*b', ' 1px', '', 'ñ', 'Arial, sans-serif'];
  const kinds = ['color', 'typography', 'spacing', 'radius', 'shadow'] as const;
  return kinds.flatMap((kind) => values.map((value) => ({ kind, value, ok: isTokenValue(kind, value) })));
}

test('the committed parity file is what Node makes today', async () => {
  const cases = [];
  for (const d of designs()) cases.push({ ...d, expected: await exportsOf(d) });
  const pages = soups().map((html) => ({ html, expected: standaloneScreen(new Map([['index.html', html], ['x.html', ''], ['s.css', 'a{color:red}']]), 'index.html', new Map([['assets/dot.png', PIXEL]]), null, true) }));
  const now = `${JSON.stringify({ designs: cases, pages, markdown: markdownCases(), tokens: tokenCases() }, null, 1)}\n`;
  if (process.env.UPDATE_PARITY) writeFileSync(GOLDEN, now);
  expect(now === readFileSync(GOLDEN, 'utf8'), 'run with UPDATE_PARITY=1, then cargo test -p prdm-export').toBe(true);
}, 60_000);
