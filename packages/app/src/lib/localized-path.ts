// SDD-186 (WO-1390): the path segments of a project or organization URL follow the chosen language. Chinese uses the
// English ones. Only known segments at their position change: slugs and ids are never rewritten.
import { getLocale, type Locale } from '../i18n/locale.js';

interface Segment {
  readonly es: string;
  readonly en: string;
  readonly children?: readonly Segment[];
}

const same = (name: string): Segment => ({ es: name, en: name });

const SETTINGS: Segment = {
  es: 'ajustes',
  en: 'settings',
  children: [
    { es: 'miembros', en: 'members' },
    { es: 'perfil', en: 'profile' },
    { es: 'tokens-personales', en: 'personal-tokens' },
    { es: 'auditoria', en: 'audit' },
  ],
};

const PROJECT_SECTIONS: readonly Segment[] = [
  {
    es: 'construir',
    en: 'build',
    children: [{ es: 'negocio', en: 'business' }, { es: 'producto', en: 'product' }, { es: 'proyeccion', en: 'projection' }, same('developer')],
  },
  { es: 'arbol', en: 'tree' },
  { es: 'ordenes', en: 'orders' },
  { es: 'entrada', en: 'inbox' },
  { es: 'documentos', en: 'documents' },
  SETTINGS,
];

/** `segments` starts at a section: the first one, then at most one of its children. Anything deeper is an id. */
function translate(segments: readonly string[], sections: readonly Segment[], locale: 'es' | 'en'): string[] {
  const [head, ...rest] = segments;
  if (head === undefined) return [];
  const known = sections.find((section) => section.es === head || section.en === head);
  if (!known) return [...segments];
  return [known[locale], ...(known.children ? translate(rest, known.children, locale) : rest)];
}

/** A route path relative to a project (`construir/developer`) in the given language. */
export function localizeSection(path: string, locale: Locale): string {
  return translate(path.split('/'), PROJECT_SECTIONS, locale === 'es' ? 'es' : 'en').join('/');
}

/** `href` (path, with or without query and hash) in the given language. Paths outside `/o/:orgSlug` stay as they are. */
export function localizePath(href: string, locale: Locale = getLocale()): string {
  const tailStart = href.search(/[?#]/);
  const path = tailStart === -1 ? href : href.slice(0, tailStart);
  const parts = path.split('/');
  if (parts[1] !== 'o') return href;
  const inProject = parts[3] === 'p';
  const start = inProject ? 5 : 3;
  const sections = inProject ? PROJECT_SECTIONS : [SETTINGS];
  const localized = [...parts.slice(0, start), ...translate(parts.slice(start), sections, locale === 'es' ? 'es' : 'en')];
  return `${localized.join('/')}${href.slice(path.length)}`;
}
