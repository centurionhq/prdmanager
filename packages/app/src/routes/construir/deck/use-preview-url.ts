/** The signed address of a deck's page. A link lasts 10 minutes and is only needed to load the frame. */
import { requestDesignPreview } from '../../../api/design.js';
import { useLoad } from '../use-load.js';

export function usePreviewUrl(orgSlug: string, projectSlug: string, designId: string, revision: number) {
  return useLoad(`${designId}:${revision}`, async () => (await requestDesignPreview(orgSlug, projectSlug, designId, { path: 'index.html' })).url);
}
