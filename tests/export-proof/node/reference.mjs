// Builds the fixtures and writes what the product's own Node modules make of them into out/node.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { sanitizeDesignHtml, sanitizeSvg, sanitizeCss } from '../../../packages/server/src/design/sanitize.ts';
import { exportDesignHtml, standaloneScreen, entryScreen } from '../../../packages/server/src/export/html.ts';
import { exportDesignReact } from '../../../packages/server/src/export/react.ts';
import { exportDesignZip } from '../../../packages/server/src/export/zip.ts';
import { exportDesignHandoff } from '../../../packages/server/src/export/handoff.ts';
import { exportDesignPdf } from '../../../packages/server/src/export/pdf.ts';
import { exportDesignPptx } from '../../../packages/server/src/export/pptx.ts';
import { LAYOUT_SCRIPT } from '../../../packages/server/src/export/pptx-layout.ts';
import { createRenderService, runSandbox, playwrightFfmpeg, playwrightHeadlessShell } from '../../../packages/server/src/render/service.ts';
import { previewContentSecurityPolicy, previewPage } from '../../../packages/server/src/preview/listener.ts';
import { signPreviewToken } from '../../../packages/server/src/preview/token.ts';
import { isPublicAddress } from '../../../packages/server/src/net/egress.ts';
import { peakWatcher } from './peak.mjs';

const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = resolve(import.meta.dirname, '../out');
const mode = process.argv[2] ?? 'all';
const put = (path, content) => {
  mkdirSync(dirname(join(OUT, path)), { recursive: true });
  writeFileSync(join(OUT, path), content);
};

/** The text files of a directory of the repository, as a design's files. */
function filesOf(dir) {
  const files = {};
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.(html|css|svg)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    files[path.slice(dir.length + 1)] = readFileSync(path, 'utf8');
  }
  return files;
}

const design = (name, kind, files, extra = {}) => ({ name, title: `Diseño «${name}» de prueba`, kind, files, images: {}, tokensCss: null, ...extra });
const repoDesigns = [];
for (const group of ['templates', 'skills', 'skills/prototype']) {
  const base = join(ROOT, 'packages/design-content', group);
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'prototype') continue;
    const files = filesOf(join(base, entry.name));
    if (Object.keys(files).some((path) => path.endsWith('.html'))) repoDesigns.push(design(`${group.replace('/', '-')}-${entry.name}`, 'web_prototype', files));
  }
}
const malicious = join(ROOT, 'packages/server/tests/fixtures/malicious-design');
for (const name of readdirSync(malicious).filter((n) => n.endsWith('.html'))) {
  repoDesigns.push(design(`malicious-${name.slice(0, -5)}`, 'web_prototype', { 'index.html': readFileSync(join(malicious, name), 'utf8') }));
}
const mine = (name) => readFileSync(join(import.meta.dirname, '../fixtures', name), 'utf8');
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const full = [
  design('deck', 'deck', { 'index.html': mine('deck.html') }, { images: { 'assets/dot.png': pixel }, tokensCss: ':root{--brand:#0a7}' }),
  design('deck-reference', 'deck', { 'index.html': readFileSync(join(ROOT, 'packages/server/tests/unit/fixtures/deck/reference.html'), 'utf8') }),
  design('multi', 'web_prototype', {
    'index.html': mine('multi.html'),
    'styles/site.css': '@import url(https://evil.test/a.css); h1{color:#0a7;background:u\\72l(https://evil.test/p)} .x{background:url("#g")}',
    'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>x()</script><title>a&nbsp;<b>b</b></title><circle cx="20" cy="20" r="18" fill="#07a" onclick="x()"/></svg>',
    'about.html': '<!doctype html><title>About</title><a href="index.html">back</a>',
  }, { images: { 'assets/dot.png': pixel } }),
  design('animation', 'graphic', { 'index.html': mine('animation.html') }),
];
const fixtures = [...full, ...repoDesigns];
put('fixtures.json', JSON.stringify(fixtures));
put('layout-script.js', LAYOUT_SCRIPT);

// ---- the sanitizer alone, over every screen and over tag soup from a fixed seed ----
let seed = 1351;
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const PIECES = ['<div>', '</div>', '<p>', '</p>', '<table>', '</table>', '<tr>', '<td>', '<b style="a:url(x)">', '</b>', '<i>', '<a href="x.html">', '</a>', '<svg viewBox="0 0 1 1">', '</svg>', '<use xlink:href="#a"/>', '<use href="http://e.test/#a"/>', '<animate attributeName="href" to="javascript:1"/>', '<animate attributeName="opacity" values="0;1" dur="1s"/>', '<math><mi>', '</math>', '<foreignObject>', '<template>', '</template>', '<noscript>', '</noscript>', '<style>a{b:url(http://e.test)}@import "x";</style>', '<script>1<2</script>', '<!-- c -->', 'texto & <', '>', '"', "'", '&nbsp;', '&amp;', '\r\n', '\u0000', 'ñ€😀', '<img src="assets/dot.png" alt="a<b>&quot;">', '<input value="<x>" onfocus=x()>', '<select><option>', '</select>', '<meta http-equiv="refresh" content="0;url=http://e.test">', '<meta charset="utf-8">', '<link rel="stylesheet" href="s.css">', '<body class="a" onload=x()>', '<html lang="es">', '<head>', '</head>', '<form action="http://e.test">', '<textarea>', '</textarea>', '<title>', '</title>', '<h1>', '<ul><li>', '<iframe src="http://e.test">', '</iframe>', '<plaintext>', '<xmp>', '<frameset>', '<image src="x">', '<br/>', '</br>', ' data-x="1" ', '<span data-cn-href="y" aria-label="z">', '<caption>', '<colgroup><col>', '<details open><summary>', '<nobr>', '<font color=red>', '<marquee>', '<object>', '<button formaction="http://e.test">', '<desc>', '<title xmlns="x">'];
const corpus = [];
for (const d of fixtures) for (const [path, html] of Object.entries(d.files)) if (path.endsWith('.html')) corpus.push({ name: `${d.name}/${path}`, html, files: { ...d.files, [path]: '' }, images: d.images });
for (let i = 0; i < 4000; i += 1) {
  let html = random(2) ? '<!DOCTYPE html>' : '';
  for (let n = 1 + random(40); n > 0; n -= 1) html += PIECES[random(PIECES.length)];
  corpus.push({ name: `soup-${i}`, html, files: { 's.css': 'a{color:red}', 'x.html': '' }, images: { 'assets/dot.png': pixel } });
}
put('corpus.json', JSON.stringify(corpus));
const sanitized = corpus.map((c) => sanitizeDesignHtml(c.html, 'index.html', new Map(Object.entries(c.files)), new Map(Object.entries(c.images))));
put('node/sanitized.json', JSON.stringify(sanitized));
put('node/svg.json', JSON.stringify(corpus.map((c) => sanitizeSvg(c.html))));
put('node/css.json', JSON.stringify(corpus.map((c) => sanitizeCss(c.html))));
const octets = [0, 1, 8, 9, 10, 11, 63, 64, 88, 99, 100, 127, 128, 168, 169, 172, 192, 198, 203, 223, 224, 240, 254, 255];
const addresses = ['::', '::1', '2606:4700::1111', '2001::1', '2001:db8::1', '2002:c000:201::', '3fff::1', 'fc00::1', 'fe80::1', '::ffff:8.8.8.8', 'fe80::1%eth0', 'nope', '1.2.3'];
for (let i = 0; i < 3000; i += 1) addresses.push(`${octets[random(octets.length)]}.${random(3) ? random(256) : octets[random(octets.length)]}.${random(256)}.${random(256)}`);
put('addresses.json', JSON.stringify(addresses));
put('node/addresses.json', JSON.stringify(addresses.map(isPublicAddress)));
console.log(`node: corpus ${corpus.length}, fixtures ${fixtures.length}`);

// ---- the preview: what a signed link is answered with ----
const ORIGIN = 'https://app.test';
const secret = 'a secret of the proof, not of any server';
const now = 1_000_000;
const { token } = signPreviewToken({ org: 'o', project: 'p', design: '00000000-0000-4000-8000-000000000000', revision: 1, user: 'u' }, secret, now);
const fixed = (sanitized) => {
  const { headers, body } = previewPage(sanitized, ORIGIN);
  const nonce = /'nonce-([^']+)'/.exec(headers['Content-Security-Policy'])[1];
  return body.replaceAll(nonce, 'NONCE');
};
const empty = '<html><head></head><body></body></html>';
const bridge = fixed(empty).slice('<html><head>'.length, -'</head><body></body></html>'.length).replaceAll('NONCE', '{nonce}');
const pages = {};
for (const d of fixtures) {
  const files = new Map(Object.entries(d.files));
  const entry = entryScreen(files);
  const others = new Map([...files].filter(([path]) => path !== entry));
  pages[d.name] = fixed(sanitizeDesignHtml(files.get(entry), entry, others, new Map(Object.entries(d.images))));
}
put('node/preview.json', JSON.stringify({ token, secret, now, csp: previewContentSecurityPolicy('NONCE', ORIGIN), bridge, pages }));
if (mode === 'sanitize') process.exit(0);

// ---- the exports ----
const watcher = peakWatcher();
const renderer = createRenderService({ browserPath: playwrightHeadlessShell(), ffmpegPath: playwrightFfmpeg(), run: watcher.run(runSandbox) });
const times = {};
const attempt = async (name, make) => {
  const started = performance.now();
  try {
    put(`node/${name}`, await make());
  } catch (error) {
    put(`node/${name}.err`, String(error.code ?? error.message));
  }
  times[name] = Math.round(performance.now() - started);
};
for (const d of fixtures) {
  const files = new Map(Object.entries(d.files));
  const images = new Map(Object.entries(d.images));
  const deck = d.kind === 'deck';
  await attempt(`${d.name}/export.html`, () => exportDesignHtml(files, images, d.tokensCss, deck).content);
  await attempt(`${d.name}/component.tsx`, () => exportDesignReact(files, d.title, images, d.tokensCss, deck).content);
  await attempt(`${d.name}/files.zip`, async () => (await exportDesignZip(files, images, d.tokensCss, deck)).content);
  await attempt(`${d.name}/handoff.zip`, async () => (await exportDesignHandoff({ title: d.title, revision: 3, section: null, files, images, tokensCss: d.tokensCss, tokens: null, deck })).content);
}
for (const d of [...full, ...repoDesigns.slice(0, 3)]) {
  const files = new Map(Object.entries(d.files));
  const images = new Map(Object.entries(d.images));
  const page = () => standaloneScreen(files, entryScreen(files), images, d.tokensCss, d.kind === 'deck');
  await attempt(`${d.name}/print.pdf`, async () => (await exportDesignPdf(renderer, { files, images, tokensCss: d.tokensCss, kind: d.kind })).content);
  for (const [viewport, width, height] of [['desktop', 1440, 900], ['tablet', 834, 1112], ['mobile', 375, 812]]) {
    await attempt(`${d.name}/${viewport}.png`, () => renderer.png({ html: page(), width, height }));
  }
  if (d.kind === 'deck') await attempt(`${d.name}/deck.pptx`, async () => (await exportDesignPptx(renderer, { files, images, tokensCss: d.tokensCss, kind: 'deck' }, d.title)).content);
  if (d.name === 'animation') await attempt(`${d.name}/video.webm`, () => renderer.video({ html: page() }));
}
put('node/metrics.json', JSON.stringify({ hostPeakRssKiB: process.resourceUsage().maxRSS, sandboxPeakBytes: watcher.peaks(), times }, null, 1));
console.log('node: exports written');
