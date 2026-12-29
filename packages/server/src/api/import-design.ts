/**
 * `.../design-import` (SDD-155; WO-1087's server half): which sources this server can import from and why not,
 * and importing one into a new design. It needs `edit_document`. A server credential is only ever used for the
 * organizations it was given to, and never leaves the server.
 */
import { designImportRequestSchema, type DesignImportCapability, type DesignImportRequest, type DesignImportSource } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { assertStorable, createDesignStore, DesignStoreError } from '../design/store.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { importFromCapture } from '../import/capture.js';
import { importFromFigma } from '../import/figma.js';
import { ImportError, type ImportedDesign, type ImportErrorCode } from '../import/imported.js';
import { importFromRepository } from '../import/repository.js';
import { importFromUrl } from '../import/url.js';
import type { Egress } from '../net/egress.js';
import { createDesignAccess } from './design-access.js';
import { createOrgSlots } from './org-slots.js';

export const DESIGN_IMPORT_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-import';

/** At once per organization: each one holds the server waiting on somebody else's. */
const MAX_IMPORTS_AT_ONCE = 2;

const MESSAGES = {
  network_disabled: 'Este servidor no tiene ese destino permitido, así que no se conecta.',
  credential_missing: 'Este servidor no tiene una credencial de Figma para tu organización.',
} as const;

const FAILURES: Partial<Record<ImportErrorCode, string>> = {
  host_not_allowed: 'that destination is not allowed on this server',
  address_not_allowed: 'that address points inside the network, which is never allowed',
  not_html: 'that address is not a web page',
  too_large: 'what was found is larger than a design may hold',
  too_complex: 'what was found is too complex to clean',
  unsupported_file: 'only HTML, CSS, SVG, JSON, Markdown and text files can be imported',
  repository_not_found: 'the repository or file is not there, or it is private and this server has no credential for it',
  invalid_address: 'that is not the address of a Figma file',
};

export interface DesignImportRouteDeps {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  egress: Egress;
}

export function registerDesignImportRoutes(app: FastifyInstance, { auth, pool, env, egress }: DesignImportRouteDeps): void {
  const config = { access: { kind: 'session' as const } };
  const { access } = createDesignAccess({ auth, pool, env });
  const oneOfFew = createOrgSlots(MAX_IMPORTS_AT_ONCE, 'this organization is already importing as much as it may at once');

  /** The server's credential, if this organization was given it. */
  const credential = (orgSlug: string, name: 'githubToken' | 'figmaToken'): string | undefined =>
    env.imports?.credentialOrgs.includes(orgSlug) ? env.imports[name] : undefined;

  function capability(source: DesignImportSource, orgSlug: string): DesignImportCapability {
    const host = source === 'repository' ? 'api.github.com' : source === 'figma' ? 'api.figma.com' : null;
    const reason =
      source === 'capture' ? null : !egress.enabled || (host && !egress.allows(host)) ? 'network_disabled' : source === 'figma' && !credential(orgSlug, 'figmaToken') ? 'credential_missing' : null;
    return reason ? { source, available: false, reason, message: MESSAGES[reason] } : { source, available: true };
  }

  async function gather(context: Awaited<ReturnType<typeof access>>, request: DesignImportRequest): Promise<{ imported: ImportedDesign; conversationId?: string }> {
    const { org, project, userId, repos } = context;
    if (request.source === 'url') return { imported: await importFromUrl(egress, request.url) };
    if (request.source === 'repository') return { imported: await importFromRepository(egress, request, credential(org.slug, 'githubToken')) };
    if (request.source === 'figma') return { imported: await importFromFigma(egress, request.fileUrl, credential(org.slug, 'figmaToken')!) };
    // Only a file of a conversation of one's own, in this project.
    const file = z.uuid().safeParse(request.attachmentId).success ? await repos.attachments.read(request.attachmentId) : null;
    const conversation = file && (await repos.agent.conversations.findById(file.conversationId));
    if (!file || !conversation || conversation.ownerId !== userId || conversation.projectId !== project.id) throw new NotFoundError();
    return { imported: importFromCapture(file), conversationId: conversation.id };
  }

  /** The design and its files, or neither: a file the store refuses is found out before the design is made. */
  async function create({ org, project, userId, repos }: Awaited<ReturnType<typeof access>>, imported: ImportedDesign, conversationId?: string) {
    assertStorable(imported.files);
    const design = await repos.designs.create({ projectId: project.id, conversationId, title: imported.title, kind: 'landing', createdBy: userId });
    const store = createDesignStore(pool, org.id);
    for (const file of imported.files) {
      await store.writeFile(design.id, { ...file, expectedVersion: null }, { createdBy: userId, origin: 'manual', summary: 'Importado' });
    }
    return design;
  }

  app.get(DESIGN_IMPORT_ROUTE, { config }, async (req) => {
    const { org } = await access(req, 'edit_document');
    return { capabilities: (['url', 'repository', 'capture', 'figma'] as const).map((source) => capability(source, org.slug)) };
  });

  app.post(DESIGN_IMPORT_ROUTE, { config }, async (req, reply) => {
    const context = await access(req, 'edit_document');
    const body = designImportRequestSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    const offered = capability(body.data.source, context.org.slug);
    if (!offered.available) throw new ConflictError(offered.message);
    try {
      const { imported, conversationId } = await oneOfFew(context.org.id, () => gather(context, body.data));
      const design = await create(context, imported, conversationId);
      return reply.code(201).send({ designId: design.id, notes: imported.notes });
    } catch (error: unknown) {
      if (error instanceof ImportError) throw new ValidationError(FAILURES[error.code] ?? 'the import could not be completed');
      if (error instanceof DesignStoreError) throw new ValidationError(error.message);
      throw error;
    }
  });
}
