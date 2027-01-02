// WO-1383: the language stored in the account wins over the browser's. Until the account has one, what was chosen on
// this browser without a session holds (WO-1400). It has to be known before the app mounts: a
// later change remounts the tree and aborts running work. So the last answer is kept in this browser and applied first.
// Not read by the shells: entering a project does not read the profile (SDD-071).
import { localeSchema, type Locale } from '@prdm/contracts';
import { getProfile, getSession, setLocale as saveLocale } from '../api/client.js';
import { detectLocale, setLocale } from '../i18n/index.js';

const CACHE_KEY = 'prdm.locale';
const CHOICE_KEY = 'prdm.locale-choice';
/** What is kept for an account that has not chosen, so the next boot does not wait for it again. */
const NONE = 'browser';
const BOOT_WAIT_MS = 2000;

/** `undefined`: nothing known yet. `null`: the account has no language. */
function readCache(): Locale | null | undefined {
  try {
    const value = window.localStorage.getItem(CACHE_KEY);
    if (value === NONE) return null;
    const cached = localeSchema.safeParse(value);
    return cached.success ? cached.data : undefined;
  } catch {
    return undefined; // Storage can be blocked by the browser.
  }
}

export function rememberLocale(locale: Locale | null): void {
  try {
    window.localStorage.setItem(CACHE_KEY, locale ?? NONE);
  } catch {
    // Blocked or full storage: the next boot asks the account again.
  }
}

function readChoice(): Locale | null {
  try {
    const choice = localeSchema.safeParse(window.localStorage.getItem(CHOICE_KEY));
    return choice.success ? choice.data : null;
  } catch {
    return null;
  }
}

/** The account's language if it has one, else the one chosen on this browser, else the browser's own. */
function applyLocale(accountLocale: Locale | null): void {
  setLocale(detectLocale(accountLocale ?? readChoice(), navigator.languages));
}

/** A choice made without a session: kept in this browser, and applied now. */
export function chooseBrowserLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(CHOICE_KEY, locale);
    // What was remembered belongs to an account that is not signed in any more.
    window.localStorage.removeItem(CACHE_KEY);
  } catch {
    // Blocked or full storage: the choice holds until the page is reloaded.
  }
  setLocale(locale);
}

/** A choice made with a session: saved in the account, and applied only once saved. Rejects when saving fails. */
export async function saveAccountLocale(locale: Locale): Promise<void> {
  await saveLocale({ locale });
  rememberLocale(locale);
  setLocale(locale);
}

/**
 * For a screen that does not know whether there is a session: with one, saved in the account (which otherwise wins on
 * the next load), rejecting when that fails; without one, or when the server does not say, kept in this browser.
 */
export async function chooseLocale(locale: Locale): Promise<void> {
  let session: Awaited<ReturnType<typeof getSession>> = null;
  try {
    session = await getSession();
  } catch (error) {
    console.warn('could not read the session', error);
  }
  if (session) return saveAccountLocale(locale);
  chooseBrowserLocale(locale);
}

/** `undefined` when it could not be read. */
async function readAccountLocale(): Promise<Locale | null | undefined> {
  try {
    const profile = await getProfile();
    // Missing on an older server, `null` until the person chooses.
    const stored = localeSchema.safeParse(profile.locale);
    const locale = stored.success ? stored.data : null;
    rememberLocale(locale);
    return locale;
  } catch (error) {
    console.warn('could not read the account language', error);
    return undefined;
  }
}

/** For right after signing in, when nothing is running yet. Never fails. */
export async function applyAccountLocale(): Promise<void> {
  const stored = await readAccountLocale();
  if (stored !== undefined) applyLocale(stored);
}

/**
 * Sets the language before the app mounts. With a cached answer it returns at once and the account is only asked to
 * refresh the cache for the next load; without one it waits for the account, up to `waitMs`. Once this has returned it
 * never changes the language.
 */
export async function prepareLocale(waitMs: number = BOOT_WAIT_MS): Promise<void> {
  const cached = readCache();
  applyLocale(cached ?? null);
  let isOver = false;

  async function reconcile(): Promise<void> {
    try {
      // The session first: the profile of a signed-out visitor answers 401, which redirects to the login.
      if (!(await getSession())) return;
    } catch (error) {
      console.warn('could not read the session', error);
      return;
    }
    const stored = await readAccountLocale();
    if (!isOver && stored !== undefined) applyLocale(stored);
  }

  const reconciled = reconcile();
  if (cached === undefined) {
    await Promise.race([reconciled, new Promise((resolve) => setTimeout(resolve, waitMs))]);
  }
  isOver = true;
}
