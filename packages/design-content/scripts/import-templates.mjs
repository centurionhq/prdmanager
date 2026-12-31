#!/usr/bin/env node
/**
 * SDD-154 F5-09: writes `templates/<id>/` from the pinned `upstream/design-templates/<n>/example.html`. The
 * upstream page is parsed, never run: it goes through the same sanitizer as a served design, which keeps only
 * known elements and nothing that points outside, so scripts, imported fonts and handlers do not survive.
 * A deck's slides are lifted into the body, each with its id, which is our deck format.
 *
 * Run from the repository root: node packages/design-content/scripts/import-templates.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse, serialize } from 'parse5';

const PACKAGE_DIR = resolve(import.meta.dirname, '..');

/** The server's own sanitizer, over `crates/server/examples/e2e_seed.rs`. */
function sanitized(source) {
  const run = ['run', '-q', '-p', 'prdm-server', '--example', 'e2e_seed'];
  return JSON.parse(execFileSync('cargo', run, { cwd: PACKAGE_DIR, input: JSON.stringify({ op: 'sanitize', source }), encoding: 'utf8' })).html;
}

export const TEMPLATES = [
  ['analytics-panel', 'dashboard', 'Panel de métricas', 'Cifras, un gráfico y una tabla reciente', 'dashboard'],
  ['pricing', 'pricing-page', 'Precios por plan', 'Planes, comparativa y preguntas', 'landing'],
  ['blog', 'blog-post', 'Nota de blog', 'Una entrada larga con encabezado y figuras', 'document'],
  ['sprint-board', 'kanban-board', 'Tablero de sprint', 'Columnas por estado con responsables', 'dashboard'],
  ['docs', 'docs-page', 'Documentación', 'Navegación, artículo e índice de la página', 'web_prototype'],
  ['product-landing', 'saas-landing', 'Portada de producto', 'Propuesta, prueba y llamada a la acción', 'landing'],
  ['invoice-sheet', 'invoice', 'Factura', 'Un comprobante imprimible con totales', 'document'],
  ['meeting', 'meeting-notes', 'Acta de reunión', 'Decisiones y acciones con responsable', 'document'],
  ['pitch', 'html-ppt-pitch-deck', 'Deck de propuesta', 'Presentar un caso y pedir una decisión', 'deck'],
  ['course', 'html-ppt-course-module', 'Módulo de capacitación', 'Enseñar un proceso con objetivos y práctica', 'deck'],
  ['incident', 'html-ppt-taste-brutalist', 'Informe de incidente', 'Explicar qué falló y qué se cambia', 'deck'],
  ['launch', 'html-ppt-product-launch', 'Lanzamiento', 'Anunciar un producto o una función', 'deck'],
];

/** The upstream decks show one slide at a time with its script: here they follow each other. */
const DECK_STYLE =
  'html,body{margin:0;overflow:auto;height:auto;width:auto}body>section.slide{position:relative!important;inset:auto!important;opacity:1!important;transform:none!important;pointer-events:auto!important;width:100%!important;height:auto!important;min-height:0!important;aspect-ratio:16/9;overflow:hidden;box-sizing:border-box}';

/** The examples that are about the upstream itself speak of a made-up product instead. */
const renamed = (html) => html.replace(/open[- ]?design/gi, 'Nimbus');

const attribute = (node, name) => node.attrs?.find((candidate) => candidate.name === name)?.value;
const hasClass = (node, name) => (attribute(node, 'class') ?? '').split(/\s+/).includes(name);

function find(node, matches, found = []) {
  if (node.tagName && matches(node)) found.push(node);
  else for (const child of node.childNodes ?? []) find(child, matches, found);
  return found;
}

function asDeck(html) {
  const document = parse(html);
  const body = find(document, (node) => node.tagName === 'body')[0];
  const head = find(document, (node) => node.tagName === 'head')[0];
  const slides = find(body, (node) => node.tagName === 'section' && hasClass(node, 'slide'));
  body.childNodes = slides.map((slide, at) => {
    slide.attrs = [...slide.attrs.filter((candidate) => candidate.name !== 'id'), { name: 'id', value: `s${at + 1}` }];
    // The counter is filled by the upstream's script.
    const drop = (node) => {
      node.childNodes = (node.childNodes ?? []).filter((child) => !(child.tagName && (hasClass(child, 'slide-number') || hasClass(child, 'notes'))));
      node.childNodes.forEach(drop);
    };
    drop(slide);
    slide.parentNode = body;
    return slide;
  });
  const style = { nodeName: 'style', tagName: 'style', namespaceURI: 'http://www.w3.org/1999/xhtml', attrs: [], childNodes: [], parentNode: head };
  style.childNodes = [{ nodeName: '#text', value: DECK_STYLE, parentNode: style }];
  head.childNodes.push(style);
  return serialize(document);
}

export async function importTemplates({ packageDir = PACKAGE_DIR } = {}) {
  await rm(join(packageDir, 'templates'), { recursive: true, force: true });
  for (const [id, source, name, when, kind] of TEMPLATES) {
    const upstream = `design-templates/${source}`;
    const original = renamed(await readFile(join(packageDir, 'upstream', upstream, 'example.html'), 'utf8'));
    const html = sanitized(kind === 'deck' ? asDeck(original) : original);
    const dir = join(packageDir, 'templates', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.html'), html);
    await writeFile(join(dir, 'template.json'), `${JSON.stringify({ name, when, kinds: [kind], upstream }, null, 2)}\n`);
  }
  return TEMPLATES.length;
}

console.log(`import-templates: ${await importTemplates()} template(s)`);
