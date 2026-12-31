// WO-1381: the i18n base (detection, per-call resolution, remount on locale change).
import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { describe, expect, it } from 'vitest';
import { defineMessages, detectLocale, formatNumber, getLocale, LocaleProvider, setLocale } from '../../src/i18n/index.js';

const messages = defineMessages({
  es: { title: 'Órdenes', count: (n: number) => (n === 1 ? '1 orden' : `${n} órdenes`) },
  en: { title: 'Orders', count: (n) => (n === 1 ? '1 order' : `${n} orders`) },
  zh: { title: '工单', count: (n) => `${n} 个工单` },
});

// Never called: `npm run typecheck` is what runs these assertions.
export function typeAssertions(): void {
  // @ts-expect-error a missing key must fail typecheck
  defineMessages({ es: { a: 'a', b: 'b' }, en: { a: 'a' }, zh: { a: 'a', b: 'b' } });
}

describe('detectLocale', () => {
  it('prefers the account locale', () => {
    expect(detectLocale('zh', ['es-AR'])).toBe('zh');
  });

  it('takes the first supported primary subtag of the navigator languages', () => {
    expect(detectLocale(null, ['fr-FR', 'ZH-Hant-TW', 'es'])).toBe('zh');
    expect(detectLocale(null, ['es-419', 'en'])).toBe('es');
  });

  it('falls back to English', () => {
    expect(detectLocale(null, ['fr', 'de-DE'])).toBe('en');
    expect(detectLocale(null, [])).toBe('en');
  });
});

describe('locale', () => {
  it('is pinned to Spanish in tests, and messages and formats resolve on each call', () => {
    expect(getLocale()).toBe('es');
    expect(messages().count(2)).toBe('2 órdenes');
    expect(formatNumber(1.5)).toBe('1,5');

    setLocale('en');

    expect(messages().count(1)).toBe('1 order');
    expect(formatNumber(1.5)).toBe('1.5');
  });

  it('remounts the tree on change, keeping the URL and syncing <html lang>', () => {
    let mounts = 0;
    function Screen() {
      useState(() => (mounts += 1));
      return <h1>{messages().title}</h1>;
    }
    const router = createMemoryRouter([{ path: '/ordenes', element: <Screen /> }], { initialEntries: ['/ordenes?q=x'] });
    render(
      <LocaleProvider>
        <RouterProvider router={router} />
      </LocaleProvider>,
    );
    expect(screen.getByRole('heading').textContent).toBe('Órdenes');
    expect(document.documentElement.lang).toBe('es');

    act(() => setLocale('zh'));

    expect(screen.getByRole('heading').textContent).toBe('工单');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(mounts).toBe(2);
    expect(router.state.location.pathname + router.state.location.search).toBe('/ordenes?q=x');
  });
});
