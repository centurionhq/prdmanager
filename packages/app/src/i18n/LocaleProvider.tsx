// WO-1381: remounts the tree when the locale changes, so every message is read again.
import { Fragment, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { getLocale, LOCALE_TAGS, subscribe, type Locale } from './locale.js';

// Spanish and English are not region specific as page languages; Chinese needs the region to pick simplified glyphs.
const HTML_LANG: Readonly<Record<Locale, string>> = { es: 'es', en: 'en', zh: LOCALE_TAGS.zh };

export function LocaleProvider({ children }: { children: ReactNode }) {
  const locale = useSyncExternalStore(subscribe, getLocale);
  useLayoutEffect(() => {
    document.documentElement.lang = HTML_LANG[locale];
  }, [locale]);
  return <Fragment key={locale}>{children}</Fragment>;
}
