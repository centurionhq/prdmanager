// WO-1381: the current locale. No React here, so plain modules (and the test setup) can use it.
export type Locale = 'es' | 'en' | 'zh';

const LOCALES: readonly Locale[] = ['es', 'en', 'zh'];

/** BCP 47 tag per locale, for `Intl` and `<html lang>`. */
export const LOCALE_TAGS: Readonly<Record<Locale, string>> = { es: 'es-AR', en: 'en-US', zh: 'zh-CN' };

// 'es' is the reference catalog; `main.tsx` replaces it with the detected locale before the first render.
let current: Locale = 'es';
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  listeners.forEach((listener) => listener());
}

/** Returns the unsubscribe function. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The account's locale, else the first supported language of the browser, else English. */
export function detectLocale(accountLocale: Locale | null, navigatorLanguages: readonly string[]): Locale {
  if (accountLocale) return accountLocale;
  for (const language of navigatorLanguages) {
    const primary = language.split('-')[0]?.toLowerCase();
    const supported = LOCALES.find((locale) => locale === primary);
    if (supported) return supported;
  }
  return 'en';
}
