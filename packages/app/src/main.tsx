// SDD-006 "Dashboard (shell)": SPA entry point.
// WO-245: must be the first import — see its own doc comment for why import order matters here.
import './zod-jitless';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The DOM provider hands React's `flushSync` to the router; without it `flushSync` navigations (the Planta's search box,
// controlled by the URL) stay in a transition and fast typing loses characters.
import { RouterProvider } from 'react-router/dom';
// ADR-008: Centurion Factory's own tokens/base styles (design/centurion-factory/src/styles), the
// canvas-approved visual source of truth, replace @prdm/ui's tokens as this SPA's design system.
import './styles/tokens.css';
import './styles/base.css';
import { router } from './router';
import { LocaleProvider } from './i18n/index.js';
import { prepareLocale } from './lib/account-locale.js';

const container = document.getElementById('root');
if (!container) {
  throw new Error('root element (#root) not found in index.html');
}

// WO-1383: the language is settled before anything is drawn (see `account-locale.ts`).
void prepareLocale().finally(() => {
  createRoot(container).render(
    <StrictMode>
      <LocaleProvider>
        <RouterProvider router={router} />
      </LocaleProvider>
    </StrictMode>,
  );
});
