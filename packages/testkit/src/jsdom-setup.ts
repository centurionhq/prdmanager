import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { setLocale } from '../../app/src/i18n/locale.js';

/**
 * Testing Library's `cleanup()` auto-runs via an `afterEach` hook when it detects a Jest-like global test
 * framework; Vitest isn't one, so this repo's jsdom project (SDD-005 "Tests", `vitest.config.ts`) wires it in
 * explicitly instead. Without this, `render()` from one `it()` block leaks its DOM into the next: `screen`
 * queries the whole `document`, and two `it()` blocks in the same file would then see duplicate elements.
 */
// WO-1381: the app's tests assert Spanish copy and jsdom reports en-US. Only sets a variable, so it is harmless to
// the other packages this setup serves.
setLocale('es');

afterEach(() => {
  cleanup();
  setLocale('es');
});
