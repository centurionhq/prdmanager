/**
 * The hand-off package for development (SDD-155; WO-1071): the screens as standalone HTML, the entry screen as
 * a React component, the design system's tokens and the notes, in one ZIP. It is only ever downloaded: the
 * person adds the link to the PRD themselves and nothing is written into any repository.
 */
import type { DesignTokens } from '@prdm/contracts';
import { tokensToCss, tokensToJson } from '../design/token-export.js';
import { entryScreen, ExportError, screensOf, standaloneScreen, type DesignFiles, type DesignImages } from './html.js';
import { componentName, exportDesignReact } from './react.js';
import { packFiles, ZIP_MAX_BYTES } from './zip.js';

export interface HandoffSource {
  title: string;
  revision: number;
  /** The section of the document it illustrates. */
  section: string | null;
  files: DesignFiles;
  images: DesignImages;
  tokensCss: string | null;
  tokens: DesignTokens | null;
  /** Its screens go without speaker notes. */
  deck?: boolean;
}

/** A title is a person's text: as Markdown it stays a line of text. */
const line = (text: string): string => text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>#|]/g, '\\$&');

function notesOf({ title, revision, section, files, tokens }: HandoffSource, component: string, converted: readonly string[]): string {
  return [
    `# ${line(title)}`,
    '',
    `Entrega a desarrollo de la versión ${revision} del diseño.${section ? ` Ilustra la sección «${line(section)}».` : ''}`,
    '',
    '## Contenido',
    '',
    ...screensOf(files).map((path) => `- ${path}: pantalla, sin scripts ni direcciones de afuera.`),
    `- ${component}: la pantalla ${entryScreen(files)} como componente de React.`,
    ...(tokens ? ['- tokens.json y tokens.css: los tokens del design system del proyecto.'] : ['- El proyecto no tiene tokens de design system para incluir.']),
    '',
    '## Notas de la conversión',
    '',
    ...converted.map((note) => `- ${note}`),
    '',
  ].join('\n');
}

export async function exportDesignHandoff(source: HandoffSource): Promise<{ content: Buffer; notes: string[] }> {
  const { title, files, images, tokensCss, tokens, deck } = source;
  const entries: [string, Uint8Array][] = [];
  let bytes = 0;
  const add = (path: string, content: string) => {
    const packed = Buffer.from(content, 'utf8');
    bytes += packed.length;
    if (bytes > ZIP_MAX_BYTES) throw new ExportError('export_too_large');
    entries.push([path, packed]);
  };
  for (const path of screensOf(files)) {
    add(path, standaloneScreen(files, path, images, tokensCss, deck));
    // Each screen is parsed whole: the server answers others between one and the next.
    await new Promise((resolve) => setImmediate(resolve));
  }
  const component = `${componentName(title)}.tsx`;
  const react = exportDesignReact(files, title, images, tokensCss, deck);
  add(component, react.content);
  if (tokens) {
    add('tokens.json', tokensToJson(tokens));
    add('tokens.css', tokensToCss(tokens));
  }
  add('notas.md', notesOf(source, component, react.notes));
  return { content: packFiles(entries), notes: [`Paquete listo: ${entries.map(([path]) => path).join(' · ')}.`.slice(0, 500)] };
}
