import type { RouteObject } from 'react-router';
import { localizeSection } from './localized-path.js';

function inLanguage(route: RouteObject, locale: 'es' | 'en', parent: string): RouteObject {
  if (route.path === undefined) return route;
  const full = localizeSection(parent ? `${parent}/${route.path}` : route.path, locale);
  const path = parent ? full.split('/').slice(parent.split('/').length).join('/') : full;
  // Only layout and screen routes, never index ones, reach this point with a path.
  return { ...route, path, ...(route.children && { children: route.children.map((child) => inLanguage(child, locale, full)) }) } as RouteObject;
}

/** Adds, for each route with a translatable path, its twin in the other language (SDD-186). */
export function withLocalizedAliases(routes: readonly RouteObject[]): RouteObject[] {
  const taken = new Set(routes.map((route) => route.path));
  const aliases = routes.flatMap((route) =>
    (['es', 'en'] as const).flatMap((locale) => {
      const alias = inLanguage(route, locale, '');
      if (taken.has(alias.path)) return [];
      taken.add(alias.path);
      return [alias];
    }),
  );
  return [...routes, ...aliases];
}
