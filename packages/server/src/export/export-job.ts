/**
 * Exports as background jobs (SDD-155; WO-1062): their own kind in the one queue, one at a time, apart from
 * design generation. The request is validated when it is read back, and the person who asked must still see
 * the project (edit it, for a video) when the job runs.
 */
import { can, exportNeedsEdit, exportRequestSchema, type ExportRequest, type ExportViewport } from '@prdm/contracts';
import { AgentJobQueueFullError, createTenantDb, DesignBusyError, purgeExpiredExports, type AgentJobRecord, type DesignRecord, type OrgRepositories } from '@prdm/db';
import type { Pool } from 'pg';
import { resolveVisibleProject } from '../api/projects.js';
import { loadDesignImages } from '../design/assets.js';
import { projectDesignSystem, projectTokensCss } from '../design/project-catalog.js';
import { createShippedDesignSystems } from '../design/shipped-systems.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { embeddedReferences } from '../design/sanitize.js';
import { requireMemberOrg } from '../api/require-member-org.js';
import { ConflictError, HttpError, RateLimitedError } from '../errors.js';
import { createJobRunner, JobError, type JobHandler, type JobRunner, type JobRunnerOptions } from '../jobs/runner.js';
import { RenderError, type RenderService } from '../render/service.js';
import { exportDesignHandoff } from './handoff.js';
import { entryScreen, exportDesignHtml, ExportError, screensOf, standaloneScreen, type DesignFiles, type DesignImages } from './html.js';
import { exportDesignMarkdown } from './markdown.js';
import { exportDesignPdf } from './pdf.js';
import { exportDesignPptx } from './pptx.js';
import { exportDesignReact } from './react.js';
import { exportDesignZip } from './zip.js';

export const EXPORT_LIMITS = {
  perOrgPerDay: 100,
  maxQueuedPerOrg: 5,
  ttlSeconds: 24 * 60 * 60,
  maxBytesPerOrg: 200 * 1024 * 1024,
  /** A recording takes minutes of a browser: far fewer of them, counted apart. */
  video: { perOrgPerDay: 10, maxQueuedPerOrg: 2 },
} as const;

export const VIEWPORTS: Record<ExportViewport, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 834, height: 1112 },
  mobile: { width: 375, height: 812 },
};

/**
 * The person asks; the job does the work. A design takes one export at a time. A video is recorded once:
 * what did not fit in its time will not fit the next, and meanwhile the others wait.
 */
export async function enqueueExport(pool: Pool, orgId: string, input: { designId: string; request: ExportRequest; requestedBy: string }): Promise<AgentJobRecord> {
  const since = new Date(new Date().toISOString().slice(0, 10));
  const video = input.request.format === 'webm';
  const limit = {
    since,
    max: video ? EXPORT_LIMITS.video.perOrgPerDay : EXPORT_LIMITS.perOrgPerDay,
    oneActivePerDesign: true,
    maxQueued: video ? EXPORT_LIMITS.video.maxQueuedPerOrg : EXPORT_LIMITS.maxQueuedPerOrg,
    ...(video ? { requestFormat: 'webm' } : { exceptFormat: 'webm' }),
  };
  const job = await createTenantDb(pool)
    .forOrg(orgId)
    .jobs.createWithinLimit({ ...input, kind: 'export', ...(video && { maxAttempts: 1 }) }, limit)
    .catch((error: unknown) => {
      if (error instanceof DesignBusyError) throw new ConflictError('this design already has an export queued or running');
      if (error instanceof AgentJobQueueFullError) throw new RateLimitedError(`this organization already has as many ${video ? 'videos' : 'exports'} waiting as it may`);
      throw error;
    });
  if (!job) throw new RateLimitedError(`this organization has used its daily ${video ? 'videos' : 'exports'}`);
  return job;
}

export interface ExportedFile {
  fileName: string;
  mediaType: string;
  content: Buffer;
  notes: string[];
}

export function exportFileName(title: string, extension: string, suffix = ''): string {
  const slug = title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `${slug || 'diseno'}${suffix}.${extension}`;
}

export interface ExportSource {
  design: DesignRecord;
  files: DesignFiles;
  images: DesignImages;
  /** The project's own design system, which the preview puts over the design's tokens. */
  tokensCss: string | null;
}

async function markdown(repos: OrgRepositories, { design }: ExportSource): Promise<ExportedFile> {
  const documents = repos.forProject(design.projectId).documents;
  const record = design.documentId ? await documents.findById(design.documentId) : null;
  const found = record ? await documents.findByDocId(record.docId) : null;
  if (!found?.latestVersion) throw new ExportError('no_document');
  const related = await repos.designs.list({ projectId: design.projectId, documentId: record!.id });
  const designs = await Promise.all(
    related.map(async ({ id, title, kind, sectionAnchor, revision }) => ({ title, kind, sectionAnchor, revision, files: (await repos.designs.listFiles(id)).map((file) => file.path) })),
  );
  const content = exportDesignMarkdown({ title: found.document.title, markdown: found.latestVersion.renderedMarkdown }, designs);
  return { fileName: exportFileName(found.document.title, 'md'), mediaType: 'text/markdown; charset=utf-8', content: Buffer.from(content), notes: [] };
}

/** One screen as asked: the files as they are, with that screen as the entry. */
function onlyScreen(files: DesignFiles, screen: string | undefined): { files: DesignFiles; screen: string } {
  if (screen === undefined) return { files, screen: entryScreen(files) };
  if (!files.has(screen) || !screen.endsWith('.html')) throw new ExportError('no_screen');
  const chosen = new Map([...files].filter(([path]) => !path.endsWith('.html') || path === screen));
  return { files: chosen, screen };
}

export async function exportDesignPng(
  renderer: RenderService,
  request: ExportRequest,
  source: Pick<ExportSource, 'files' | 'images' | 'tokensCss'> & { design: Pick<DesignRecord, 'title' | 'kind'> },
  signal?: AbortSignal,
): Promise<ExportedFile> {
  const { files, screen } = onlyScreen(source.files, request.screen);
  const viewport = request.viewport ?? 'desktop';
  const size = VIEWPORTS[viewport];
  const content = await renderer.png({ html: standaloneScreen(files, screen, source.images, source.tokensCss, source.design.kind === 'deck'), ...size }, signal);
  const others = screensOf(source.files).length - 1;
  return {
    fileName: exportFileName(source.design.title, 'png', `-${viewport}`),
    mediaType: 'image/png',
    content,
    notes: [
      `La imagen muestra la primera pantalla de ${size.width}×${size.height} px; lo que queda más abajo no entra.`,
      ...(others > 0 ? [`Se dibujó ${screen}; las otras ${others} pantallas se exportan por separado.`] : []),
    ],
  };
}

/** The package for development of a design as it is now. */
export async function handoffOf(repos: OrgRepositories, catalog: DesignSystemCatalog, { design, files, images, tokensCss }: ExportSource): Promise<ExportedFile> {
  const system = await projectDesignSystem(catalog, repos.designSystems, design.projectId);
  const { content, notes } = await exportDesignHandoff({
    title: design.title,
    revision: design.revision,
    section: design.sectionAnchor,
    files,
    images,
    tokensCss,
    tokens: system?.document?.tokens ?? null,
    deck: design.kind === 'deck',
  });
  return { fileName: exportFileName(design.title, 'zip', '-entrega'), mediaType: 'application/zip', content, notes };
}

async function produce(renderer: RenderService, repos: OrgRepositories, catalog: DesignSystemCatalog, request: ExportRequest, source: ExportSource, signal: AbortSignal): Promise<ExportedFile> {
  const { title } = source.design;
  const deck = source.design.kind === 'deck';
  switch (request.format) {
    case 'html': {
      const { content, notes } = exportDesignHtml(onlyScreen(source.files, request.screen).files, source.images, source.tokensCss, deck);
      return { fileName: exportFileName(title, 'html'), mediaType: 'text/html; charset=utf-8', content: Buffer.from(content), notes };
    }
    case 'react': {
      const { content, notes } = exportDesignReact(onlyScreen(source.files, request.screen).files, title, source.images, source.tokensCss, deck);
      return { fileName: exportFileName(title, 'tsx'), mediaType: 'text/plain; charset=utf-8', content: Buffer.from(content), notes };
    }
    case 'zip': {
      const { content, notes } = await exportDesignZip(source.files, source.images, source.tokensCss, deck);
      return { fileName: exportFileName(title, 'zip'), mediaType: 'application/zip', content, notes };
    }
    case 'pdf': {
      const { content, notes } = await exportDesignPdf(renderer, { ...source, kind: source.design.kind }, signal);
      return { fileName: exportFileName(title, 'pdf'), mediaType: 'application/pdf', content, notes };
    }
    case 'pptx': {
      if (source.design.kind !== 'deck') throw new JobError('not_a_deck');
      const { content, notes } = await exportDesignPptx(renderer, { ...source, kind: 'deck' }, title, signal);
      return { fileName: exportFileName(title, 'pptx'), mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', content, notes };
    }
    case 'handoff':
      return handoffOf(repos, catalog, source);
    case 'markdown':
      return markdown(repos, source);
    case 'png':
      return exportDesignPng(renderer, request, source, signal);
    case 'webm': {
      const { files, screen } = onlyScreen(source.files, request.screen);
      const content = await renderer.video({ html: standaloneScreen(files, screen, source.images, source.tokensCss, deck) }, signal);
      return { fileName: exportFileName(title, 'webm'), mediaType: 'video/webm', content, notes: [`Se grabó ${screen} a 1280×720.`] };
    }
  }
}

/** The design's current files; `null` if it is gone. */
export async function loadSource(repos: OrgRepositories, catalog: DesignSystemCatalog, designId: string): Promise<ExportSource | null> {
  const design = await repos.designs.findById(designId);
  if (!design) return null;
  const files = new Map<string, string>();
  for (const { path } of await repos.designs.listFiles(designId)) files.set(path, (await repos.designs.readFile(designId, path))?.content ?? '');
  const references = new Set<string>();
  for (const [path, content] of files) if (path.endsWith('.html')) for (const reference of embeddedReferences(content, path)) references.add(reference);
  const tokensCss = await projectTokensCss(catalog, repos.designSystems, design.projectId);
  return { design, files, images: await loadDesignImages(repos, design, references), tokensCss };
}

async function stillMay(pool: Pool, repos: OrgRepositories, orgId: string, design: DesignRecord, userId: string, action: 'view' | 'edit_document'): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ slug: string }>('SELECT slug FROM organization WHERE id = $1', [orgId]);
    const org = await requireMemberOrg(pool, rows[0]!.slug, userId);
    const project = (await repos.projects.findById(design.projectId))!;
    const { subject } = await resolveVisibleProject(pool, org, project.slug, userId);
    return can(subject, action);
  } catch (error: unknown) {
    if (error instanceof HttpError) return false;
    throw error;
  }
}

export function createExportJobHandler(pool: Pool, renderer: RenderService, catalog: DesignSystemCatalog = createShippedDesignSystems()): (orgId: string) => JobHandler {
  return (orgId) => async (job, { signal }) => {
    const repos = createTenantDb(pool).forOrg(orgId);
    const request = exportRequestSchema.safeParse(job.request);
    if (!request.success) throw new JobError('invalid_request');
    await purgeExpiredExports(pool);
    const source = await loadSource(repos, catalog, job.designId);
    if (!source) throw new JobError('design_gone');
    const needed = exportNeedsEdit(request.data.format) ? 'edit_document' : 'view';
    if (!(await stillMay(pool, repos, orgId, source.design, job.requestedBy, needed))) throw new JobError('access_lost');
    let file: ExportedFile;
    try {
      file = await produce(renderer, repos, catalog, request.data, source, signal);
    } catch (error: unknown) {
      if (error instanceof ExportError) throw new JobError(error.code);
      if (error instanceof RenderError) {
        if (error.code === 'isolation_unavailable') throw new JobError(error.code);
        throw new JobError(`render_${error.code}`, error.code === 'timeout' || error.code === 'failed');
      }
      throw error;
    }
    if (signal.aborted) return;
    const saved = await repos.exports.save({
      ...file,
      designId: job.designId,
      jobId: job.id,
      format: request.data.format,
      requestedBy: job.requestedBy,
      ttlSeconds: EXPORT_LIMITS.ttlSeconds,
      maxBytesPerOrg: EXPORT_LIMITS.maxBytesPerOrg,
    });
    if (!saved) throw new JobError('export_quota');
  };
}

export interface ExportJobRunnerOptions extends Omit<JobRunnerOptions, 'handler' | 'owner' | 'kind' | 'concurrency'> {
  renderer: RenderService;
  owner?: string;
  /** Lanes another server owns: none of their jobs is taken here. */
  except?: readonly string[];
}

/**
 * Two lanes of one at a time each, so a recording, which takes minutes, keeps no picture, PDF or deck
 * waiting. Both take jobs of the `export` kind; the queue tells them apart by the format.
 */
export function createExportJobRunner({ renderer, owner = `exports-${process.pid}`, except = [], ...options }: ExportJobRunnerOptions): JobRunner {
  const handlerFor = createExportJobHandler(options.pool, renderer);
  const lanes = (['export', 'video'] as const).filter((kind) => !except.includes(kind)).map((kind) =>
    createJobRunner({ ...options, owner, kind, concurrency: 1, handler: (job, context) => handlerFor(job.orgId)(job, context) }),
  );
  return {
    start: () => lanes.forEach((lane) => lane.start()),
    tick: async () => void (await Promise.all(lanes.map((lane) => lane.tick()))),
    idle: async () => void (await Promise.all(lanes.map((lane) => lane.idle()))),
    stop: async () => void (await Promise.all(lanes.map((lane) => lane.stop()))),
  };
}
