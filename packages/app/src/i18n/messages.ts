// WO-1381: typed catalogs. `es` gives the shape; `en` and `zh` must match it.
import { getLocale, type Locale } from './locale.js';

/** The shape of `T` with literal strings widened to `string`; functions keep their parameters. */
export type Widen<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => Widen<R>
    : { [K in keyof T]: Widen<T[K]> };

/** Returns a function that gives the catalog of the locale current at the time of the call. */
export function defineMessages<T extends object>(catalogs: { es: T; en: NoInfer<Widen<T>>; zh: NoInfer<Widen<T>> }): () => Widen<T> {
  const byLocale = catalogs as unknown as Record<Locale, Widen<T>>;
  return () => byLocale[getLocale()];
}
