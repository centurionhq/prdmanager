import { describe, expect, it } from 'vitest';
import { localizePath } from '../../src/lib/localized-path.js';

/** SDD-186 (WO-1390): only known segments, at their position, change with the language. */
describe('localizePath', () => {
  it.each([
    ['/o/acme/p/web/ordenes', 'en', '/o/acme/p/web/orders'],
    ['/o/acme/p/web/orders', 'es', '/o/acme/p/web/ordenes'],
    ['/o/acme/p/web/ajustes/miembros', 'zh', '/o/acme/p/web/settings/members'],
    ['/o/acme/settings/personal-tokens', 'es', '/o/acme/ajustes/tokens-personales'],
    ['/o/acme/p/web/arbol/ordenes', 'en', '/o/acme/p/web/tree/ordenes'],
    ['/o/acme/p/web/documents/PRD-1', 'es', '/o/acme/p/web/documentos/PRD-1'],
    ['/o/acme/p/web/construir/proyeccion/producto?q=ordenes#arbol', 'en', '/o/acme/p/web/build/projection/producto?q=ordenes#arbol'],
  ] as const)('%s in %s is %s', (from, locale, to) => {
    expect(localizePath(from, locale)).toBe(to);
  });

  it.each(['/o/ordenes/p/entrada', '/o/ajustes', '/settings/tokens', '/login', '/admin'])('leaves %s alone', (path) => {
    expect(localizePath(path, 'en')).toBe(path);
  });
});
