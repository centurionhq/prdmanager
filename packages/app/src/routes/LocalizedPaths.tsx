/**
 * SDD-186 (WO-1390): the single redirect point for localized paths. Either spelling of a route renders its screen, and
 * the URL is replaced with the one of the current language, keeping query and hash. A language switch lands here too,
 * after `LocaleProvider` has remounted the whole tree (screen state is lost). The redirect itself does not remount the
 * screen: `Navigate` sits next to the outlet instead of replacing it.
 */
import type { ReactElement } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { localizePath } from '../lib/localized-path.js';

export function LocalizedPaths(): ReactElement {
  const { pathname, search, hash, state } = useLocation();
  const localized = localizePath(pathname);

  return (
    <>
      <Outlet />
      {localized !== pathname && <Navigate to={{ pathname: localized, search, hash }} state={state} replace />}
    </>
  );
}
