/**
 * `documents/:docId`, the address a document used to have (bookmarks, links already written): it opens in
 * Construir now (WO-1227), with the panel it asked for.
 */
import type { ReactElement } from 'react';
import { Navigate, useLocation, useParams } from 'react-router';
import { projectBasePath } from '../components/shell/project-nav.js';

export function DocumentRedirect(): ReactElement {
  const { orgSlug = '', projectSlug = '', docId = '' } = useParams<{ orgSlug: string; projectSlug: string; docId: string }>();
  const { search, hash } = useLocation();
  const asked = new URLSearchParams(search);
  const params = new URLSearchParams({ documento: docId });
  const panel = asked.get('panel');
  if (panel) params.set('panel', panel);
  return <Navigate to={{ pathname: `${projectBasePath(orgSlug, projectSlug)}/construir`, search: params.toString(), hash }} replace />;
}
