import { projectBasePath } from '../components/shell/project-nav.js';

/** Where a document opens, from anywhere: the conversation, with the document at the right (WO-1227). */
export function documentHref(orgSlug: string, projectSlug: string, docId: string, hash = ''): string {
  return `${projectBasePath(orgSlug, projectSlug)}/construir?documento=${encodeURIComponent(docId)}${hash}`;
}
