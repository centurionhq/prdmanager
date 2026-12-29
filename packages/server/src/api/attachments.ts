/**
 * `.../construir/conversations/:id/attachments` (SDD-155, R18.1; WO-1075). One file per request; its type is
 * decided by its content, it is bounded per file, conversation and organization, and only the conversation's
 * owner reaches it. It is only ever handed back as a download.
 */
import multipart from '@fastify/multipart';
import { annotationCaptureSchema, ATTACHMENT_LIMITS, attachmentKindOf, attachmentMaxBytes, type Attachment, type AttachmentType } from '@prdm/contracts';
import type { AttachmentMeta } from '@prdm/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import type { ServerEnv } from '../env.js';
import { captureAnnotations } from '../export/annotation-capture.js';
import { loadSource } from '../export/export-job.js';
import { ExportError } from '../export/html.js';
import { ConflictError, HttpError, NotFoundError, ValidationError } from '../errors.js';
import { createOrgSlots } from './org-slots.js';
import { detectFile, safeFileName, type DetectedFile } from '../import/file-type.js';
import { RenderError, type RenderService } from '../render/service.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, type ConversationRouteParams } from './construir-access.js';

export const ATTACHMENTS_ROUTE = `${CONSTRUIR_ROUTE_PREFIX}/:conversationId/attachments`;

const LARGEST = Math.max(...Object.values(ATTACHMENT_LIMITS.maxBytes));
const EXTENSIONS: Partial<Record<AttachmentType, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
const TOO_LARGE = 'the file is larger than its type allows';
const CONVERSATION_FULL = 'this conversation already holds as many files or bytes as it may';
/** At once per organization: each holds its file in memory and may wait on the one isolated process. */
const MAX_UPLOADS_AT_ONCE = 2;

export type AttachmentView = Attachment & { path: string | null; readable: boolean };

export function toAttachmentView(file: AttachmentMeta): AttachmentView {
  const type = file.mediaType as AttachmentType;
  return {
    id: file.id,
    name: file.name,
    type,
    bytes: file.bytes,
    width: file.width,
    height: file.height,
    createdAt: file.createdAt.toISOString(),
    path: file.path,
    /** Whether the model can be given its text. */
    readable: file.hasText,
  };
}

const assetStem = (name: string): string => {
  const stem = name.replace(/\.[^.]*$/, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return stem || 'imagen';
};

/** What the model may read of the file; a PDF's text is taken out in the isolated process, or not at all. */
async function textOf(file: DetectedFile, renderer: RenderService): Promise<string | null> {
  const kind = attachmentKindOf(file.type);
  if (kind === 'text') return file.content.toString('utf8');
  if (kind !== 'pdf') return null;
  const read = await renderer.pdfText(file.content).catch(() => null);
  // Postgres takes no NUL in text.
  return read && read.text.trim() !== '' ? read.text.replaceAll('\u0000', '') : null;
}

async function readUpload(req: FastifyRequest): Promise<{ name: string; content: Buffer }> {
  if (!req.isMultipart()) throw new ValidationError('send one file as multipart/form-data');
  try {
    const part = await req.file();
    if (!part || part.fieldname !== 'file') throw new ValidationError('send one file in the "file" field');
    return { name: safeFileName(part.filename), content: await part.toBuffer() };
  } catch (error: unknown) {
    if (error instanceof HttpError) throw error;
    if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError('payload_too_large', TOO_LARGE);
    throw new ValidationError('the upload could not be read');
  }
}

export interface AttachmentRouteDeps {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  renderer: RenderService;
  catalog: DesignSystemCatalog;
}

export function registerAttachmentRoutes(app: FastifyInstance, { auth, pool, env, renderer, catalog }: AttachmentRouteDeps): void {
  const config = { access: { kind: 'session' as const } };

  async function owned(req: FastifyRequest) {
    const params = req.params as ConversationRouteParams & { attachmentId?: string };
    const access = await requireConstruirAccess({ auth, pool, env }, req, params);
    const conversation = await requireOwnConversation(access, params.conversationId);
    return { ...access, conversation, attachmentId: params.attachmentId };
  }

  async function findFile(req: FastifyRequest) {
    const context = await owned(req);
    const file = z.uuid().safeParse(context.attachmentId).success ? await context.tenantDb.attachments.read(context.attachmentId!) : null;
    if (!file || file.conversationId !== context.conversation.id) throw new NotFoundError();
    return { ...context, file };
  }

  const oneOfFew = createOrgSlots(MAX_UPLOADS_AT_ONCE, 'this organization is already uploading as much as it may at once');

  // Multipart is only understood here.
  void app.register(async (scope) => {
    await scope.register(multipart, { limits: { fileSize: LARGEST, files: 1, fields: 0, parts: 1 } });

    scope.post(ATTACHMENTS_ROUTE, { config }, async (req, reply) => {
      const { conversation, userId, tenantDb, org } = await owned(req);
      return oneOfFew(org.id, async () => {
      const upload = await readUpload(req);
      const file = detectFile(upload.content);
      if (file === 'too_large') throw new HttpError('payload_too_large', TOO_LARGE);
      if (!file) throw new ValidationError('this kind of file cannot be attached');
      const kind = attachmentKindOf(file.type)!;
      if (file.content.length > attachmentMaxBytes(kind)) throw new HttpError('payload_too_large', TOO_LARGE);
      // Asked before anything is spent on the file; `add` asks again, under its lock.
      const held = await tenantDb.attachments.list(conversation.id);
      if (held.length >= ATTACHMENT_LIMITS.maxPerConversation || held.reduce((sum, { bytes }) => sum + bytes, file.content.length) > ATTACHMENT_LIMITS.maxBytesPerConversation) {
        throw new ConflictError(CONVERSATION_FULL);
      }
      const extension = EXTENSIONS[file.type] ?? null;
      const added = await tenantDb.attachments.add(
        {
          conversationId: conversation.id,
          uploadedBy: userId,
          name: upload.name,
          mediaType: file.type,
          content: file.content,
          width: file.width,
          height: file.height,
          extractedText: await textOf(file, renderer),
          assetStem: extension ? assetStem(upload.name) : null,
          assetExtension: extension,
        },
        ATTACHMENT_LIMITS,
      );
      if (added === 'conversation_full') throw new ConflictError(CONVERSATION_FULL);
      if (added === 'organization_full') throw new ConflictError('this organization already holds as many attached bytes as it may');
      return reply.code(201).send({ attachment: toAttachmentView(added) });
      });
    });
  });

  // The marked screen as a picture, for people (WO-1074): the words are what the model is sent.
  app.post(`${ATTACHMENTS_ROUTE}/captures`, { config }, async (req, reply) => {
    const { conversation, userId, tenantDb, org, project } = await owned(req);
    const body = annotationCaptureSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    return oneOfFew(org.id, async () => {
      const source = await loadSource(tenantDb, catalog, body.data.designId);
      if (!source || source.design.projectId !== project.id) throw new NotFoundError();
      let content: Buffer;
      try {
        content = await captureAnnotations(renderer, source, body.data);
      } catch (error: unknown) {
        if (error instanceof ExportError) throw new ValidationError('that screen cannot be drawn');
        if (error instanceof RenderError) throw new ConflictError('this server could not draw the screen in isolation');
        throw error;
      }
      if (content.length > attachmentMaxBytes('image')) throw new HttpError('payload_too_large', TOO_LARGE);
      const { path, width, height } = body.data;
      const added = await tenantDb.attachments.add(
        {
          conversationId: conversation.id,
          uploadedBy: userId,
          name: safeFileName(`captura-${path.replace(/\.html$/, '').replaceAll('/', '-')}.png`),
          mediaType: 'image/png',
          content,
          width,
          height,
          extractedText: null,
          // No path: it is not a resource a design can embed.
          assetStem: null,
          assetExtension: null,
        },
        ATTACHMENT_LIMITS,
      );
      if (added === 'conversation_full') throw new ConflictError(CONVERSATION_FULL);
      if (added === 'organization_full') throw new ConflictError('this organization already holds as many attached bytes as it may');
      return reply.code(201).send({ attachment: toAttachmentView(added) });
    });
  });

  app.get(ATTACHMENTS_ROUTE, { config }, async (req) => {
    const { conversation, tenantDb } = await owned(req);
    return { attachments: (await tenantDb.attachments.list(conversation.id)).map(toAttachmentView) };
  });

  const onSend = async (_req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (reply.statusCode === 200) reply.header('content-security-policy', "sandbox; default-src 'none'");
    return payload;
  };

  app.get(`${ATTACHMENTS_ROUTE}/:attachmentId/content`, { config, onSend }, async (req, reply) => {
    const { file } = await findFile(req);
    return reply
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
      .header('content-type', file.mediaType)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(file.content);
  });

  app.delete(`${ATTACHMENTS_ROUTE}/:attachmentId`, { config }, async (req, reply) => {
    const { file, tenantDb } = await findFile(req);
    await tenantDb.attachments.remove(file.id);
    return reply.code(204).send();
  });
}
