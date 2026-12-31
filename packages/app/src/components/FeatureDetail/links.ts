import { documentHref } from '../../lib/document-href.js';
import { localizePath } from '../../lib/localized-path.js';

/** Where each id of the detail leads. */
export interface DetailLinks {
  /** The same screen with that id open. */
  readonly tree: (id: string) => string;
  /** The document itself. */
  readonly document: (id: string) => string;
}

/** Work orders and feedback are not documents the conversation opens: those stay in the tree. */
export function detailLinks(orgSlug: string, projectSlug: string, tree: (id: string) => string): DetailLinks {
  return { tree, document: (id) => (/^(WO|FB)-/.test(id) ? tree(id) : localizePath(documentHref(orgSlug, projectSlug, id))) };
}
