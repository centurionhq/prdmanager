/**
 * Importing chosen files of a GitHub repository (SDD-155; WO-1083): read through the contents API by the single
 * egress, never cloned or run. Only styles, tokens and markup, each cleaned as a design file.
 */
import { designPathSchema } from '@prdm/contracts';
import { sanitizeCss, sanitizeDesignHtml, sanitizeSvg, TOO_COMPLEX } from '../design/sanitize.js';
import { EgressError, type Egress } from '../net/egress.js';
import { assertFits, designTitle, ImportError, type ImportedDesign } from './imported.js';

const EXTENSION = /\.(html|css|svg|json|md|txt)$/i;

/** The repository's path as a design path: no hidden or odd segment. */
function designPath(path: string): string {
  const segments = path.split('/').map((segment) => segment.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'x');
  const name = segments.pop()!.replace(EXTENSION, (extension) => extension.toLowerCase());
  const candidate = [...segments.slice(-5), name].join('/');
  if (!designPathSchema.safeParse(candidate).success) throw new ImportError('unsupported_file');
  return candidate;
}

async function read(egress: Egress, repository: string, path: string, token: string | undefined): Promise<string> {
  const url = `https://api.github.com/repos/${repository}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  try {
    const response = await egress.get(url, {
      headers: { accept: 'application/vnd.github.raw+json', 'x-github-api-version': '2022-11-28' },
      secretHeaders: token ? { authorization: `Bearer ${token}` } : undefined,
      maxBytes: 1024 * 1024,
    });
    return response.body.toString('utf8');
  } catch (error: unknown) {
    if (!(error instanceof EgressError)) throw error;
    // GitHub answers the same for a private repository and for one that is not there.
    throw new ImportError(error.status === 404 || error.status === 401 || error.status === 403 ? 'repository_not_found' : error.code);
  }
}

const SCREEN_HEAD = '<!DOCTYPE html>\n<html lang="es"><head><meta charset="utf-8"><title>Importado</title>';

export async function importFromRepository(egress: Egress, { repository, paths }: { repository: string; paths: readonly string[] }, token?: string): Promise<ImportedDesign> {
  if (!paths.every((path) => EXTENSION.test(path))) throw new ImportError('unsupported_file');
  const sources = new Map<string, string>();
  for (const path of paths) sources.set(designPath(path), await read(egress, repository, path, token));

  const stylesheets = new Map([...sources].filter(([path]) => path.endsWith('.css')).map(([path, css]) => [path, sanitizeCss(css)]));
  const clean = (path: string, source: string): string => {
    if (path.endsWith('.css')) return stylesheets.get(path)!;
    if (path.endsWith('.html')) {
      const html = sanitizeDesignHtml(source, path, new Map([...sources, ...stylesheets]));
      if (html === TOO_COMPLEX) throw new ImportError('too_complex');
      return html;
    }
    if (!path.endsWith('.svg')) return source;
    const svg = sanitizeSvg(source);
    if (!svg) throw new ImportError('unsupported_file');
    return svg;
  };
  const files = [...sources].map(([path, source]) => ({ path, content: assertFits(clean(path, source)) }));
  if (!files.some((file) => file.path.endsWith('.html'))) {
    const links = [...stylesheets.keys()].map((path) => `<link rel="stylesheet" href="${path}">`).join('');
    files.push({ path: 'index.html', content: `${SCREEN_HEAD}${links}</head><body><p>Archivos importados del repositorio.</p></body></html>` });
  }
  return { title: designTitle(repository, 'Repositorio'), files, notes: ['Se copiaron los archivos elegidos; nada del repositorio se clona ni se ejecuta.'] };
}
