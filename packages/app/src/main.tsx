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
import { detectLocale, LocaleProvider, setLocale } from './i18n/index.js';

const container = document.getElementById('root');
if (!container) {
  throw new Error('root element (#root) not found in index.html');
}

// WO-1381: the account's locale is wired in by a later work order.
setLocale(detectLocale(null, navigator.languages));

createRoot(container).render(
  <StrictMode>
    <LocaleProvider>
      <RouterProvider router={router} />
    </LocaleProvider>
  </StrictMode>,
);
