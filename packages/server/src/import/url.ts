/**
 * Importing a page by its address (SDD-155; WO-1082): the page and its stylesheets, fetched through the single
 * egress, rebuilt by the delivery sanitizer into one screen. No script, no request out, no telemetry survives.
 */
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { DesignTooComplexError, parseDesignHtml } from '../design/parse.js';
import { sanitizeDesignHtml, TOO_COMPLEX } from '../design/sanitize.js';
import { EgressError, type Egress } from '../net/egress.js';
import { assertFits, designTitle, ImportError, type ImportedDesign } from './imported.js';

export { ImportError };

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

/** Asked for, not obtained: a page may list thousands that fail or never answer. */
const MAX_STYLESHEETS = 10;
/** After this long no further stylesheet is asked for. */
const STYLESHEETS_DEADLINE_MS = 30_000;

function elements(nodes: readonly Node[], found: Element[] = []): Element[] {
  for (const node of nodes) {
    if (!('tagName' in node)) continue;
    found.push(node);
    elements(node.childNodes, found);
  }
  return found;
}

const attribute = (element: Element, name: string) => element.attrs.find((candidate) => candidate.name === name)?.value;

export async function fetchThrough(egress: Egress, url: string, options?: Parameters<Egress['get']>[1]) {
  try {
    return await egress.get(url, options);
  } catch (error: unknown) {
    if (error instanceof EgressError) throw new ImportError(error.code);
    throw error;
  }
}

function parsePage(source: string): DefaultTreeAdapterTypes.Document {
  try {
    return parseDesignHtml(source);
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) throw new ImportError('too_complex');
    throw error;
  }
}

export async function importFromUrl(egress: Egress, url: string): Promise<ImportedDesign> {
  const page = await fetchThrough(egress, url);
  if (!/^text\/html\b/i.test(page.contentType)) throw new ImportError('not_html');
  const document = parsePage(page.body.toString('utf8'));
  const all = elements(document.childNodes);

  // Each stylesheet it can fetch becomes a file of its own for the sanitizer to embed.
  const stylesheets = new Map<string, string>();
  let missed = 0;
  const asked = new Map<string, string | null>();
  const deadline = Date.now() + STYLESHEETS_DEADLINE_MS;
  async function fetched(target: string): Promise<string | null> {
    if (asked.has(target)) return asked.get(target)!;
    if (asked.size >= MAX_STYLESHEETS || Date.now() >= deadline) return null;
    const css = await egress.get(target).then(({ body }) => body.toString('utf8'), () => null);
    asked.set(target, css);
    return css;
  }
  for (const link of all.filter((element) => element.tagName === 'link' && attribute(element, 'rel')?.trim().toLowerCase() === 'stylesheet')) {
    const href = attribute(link, 'href');
    const target = href && URL.canParse(href, page.url) ? new URL(href, page.url).href : null;
    const css = target ? await fetched(target) : null;
    const name = `import-${stylesheets.size + 1}.css`;
    if (css !== null) stylesheets.set(name, css);
    else missed += 1;
    link.attrs = css !== null ? [{ name: 'rel', value: 'stylesheet' }, { name: 'href', value: name }] : [];
  }

  const title = all.find((element) => element.tagName === 'title');
  const content = sanitizeDesignHtml(serialize(document), 'index.html', stylesheets);
  if (content === TOO_COMPLEX) throw new ImportError('too_complex');
  return {
    title: designTitle(title ? title.childNodes.map((child) => ('value' in child ? child.value : '')).join('') : '', new URL(page.url).hostname),
    files: [{ path: 'index.html', content: assertFits(content) }],
    notes: [
      'Se importaron el HTML y el CSS. Los scripts, las imágenes externas y los enlaces no se conservan.',
      ...(missed > 0 ? [`No se pudo traer ${missed} hoja${missed === 1 ? '' : 's'} de estilos (destino no permitido o sin respuesta).`.replace('No se pudo traer 1 hoja de estilos', 'Quedó fuera 1 hoja de estilos')] : []),
    ],
  };
}
