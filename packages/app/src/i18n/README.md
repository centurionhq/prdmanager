# i18n (WO-1381)

Locales: `es` (reference), `en`, `zh`.

## Add a catalog

One catalog file per area, next to the area (`routes/planta/messages.ts`) or under `i18n/catalog/<area>.ts`.

```ts
import { defineMessages } from '../../i18n/index.js';

export const plantaMessages = defineMessages({
  es: { title: 'Planta', orders: (n: number) => (n === 1 ? '1 orden' : `${n} órdenes`) },
  en: { title: 'Production line', orders: (n) => (n === 1 ? '1 order' : `${n} orders`) },
  zh: { title: '生产线', orders: (n) => `${n} 个工单` },
});

// In a component or a function:
const t = plantaMessages();
t.title;
t.orders(3);
```

`es` gives the shape: a key missing or extra in `en` or `zh` fails `npm run typecheck`. Annotate the parameters
of the `es` functions; the other two inherit them. Plurals and interpolation are functions inside each language.

Dates and numbers: `formatDate`, `formatTime`, `formatDateTime`, `formatNumber`, and `localeTag()` for any other
`Intl` or `toLocale*` call. Do not write `'es-AR'` in a screen.

## The rule: no resolved strings in module-level constants

A module runs once, so a string resolved there stays in the first locale. Use functions or getters.

```ts
// Wrong
const TITLE = plantaMessages().title;
const COLUMNS = [{ key: 'title', header: plantaMessages().title }];

// Right
const title = () => plantaMessages().title;
const columns = () => [{ key: 'title', header: plantaMessages().title }];
const COLUMNS = [{ key: 'title', get header() { return plantaMessages().title; } }];
```

The same applies to `Intl` formatters and to JSX props in module constants (`<LoadingState label={...} />`).

## Tests

The jsdom setup pins `es`. A test that needs another locale calls `setLocale`; it is reset after each test.
