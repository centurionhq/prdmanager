/**
 * Attached images as resources of a design (SDD-155; WO-1078): a screen names one as `assets/<name>`, and it
 * is embedded as `data:` when the screen is served or exported. They are the images of the design's
 * conversation; the model only ever learns their name and size.
 */
import type { AttachmentMeta, DesignRecord, OrgRepositories } from '@prdm/db';

/** What `sanitizeDesignHtml` lets a screen embed of them. */
const MAX_ATTACHED_BYTES = 16 * 1024 * 1024;

export async function listDesignImages(repos: OrgRepositories, design: Pick<DesignRecord, 'conversationId'>): Promise<(AttachmentMeta & { path: string })[]> {
  if (!design.conversationId) return [];
  return (await repos.attachments.list(design.conversationId)).filter((file): file is AttachmentMeta & { path: string } => file.path !== null);
}

/** `path → data:` URL of those of the design's images that `references` names. */
export async function loadDesignImages(repos: OrgRepositories, design: Pick<DesignRecord, 'conversationId'>, references: ReadonlySet<string>): Promise<Map<string, string>> {
  const images = new Map<string, string>();
  let loaded = 0;
  for (const meta of await listDesignImages(repos, design)) {
    if (!references.has(meta.path)) continue;
    // Past what a screen may embed, nothing more is read: the one that crossed it already refuses the screen.
    if (loaded > MAX_ATTACHED_BYTES) break;
    loaded += Math.ceil(meta.bytes / 3) * 4;
    const file = await repos.attachments.read(meta.id);
    if (file) images.set(meta.path, `data:${file.mediaType};base64,${file.content.toString('base64')}`);
  }
  return images;
}
