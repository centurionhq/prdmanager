/**
 * The sources this server can import a design from, fetching one and making the design of it (SDD-155;
 * WO-1087). The routes and the conversation's cards go through here. A server credential is only ever used for
 * the organizations it was given to, and never leaves the server.
 */
import type { DesignImportCapability, DesignImportRequest, DesignImportSource } from '@prdm/contracts';
import type { OrgRepositories } from '@prdm/db';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createOrgSlots } from '../api/org-slots.js';
import { assertStorable, createDesignStore } from '../design/store.js';
import type { ServerEnv } from '../env.js';
import { NotFoundError } from '../errors.js';
import { createEgress, type Egress, type EgressOptions } from '../net/egress.js';
import { importFromCapture } from './capture.js';
import { importFromFigma } from './figma.js';
import { ImportError, type ImportedDesign, type ImportErrorCode } from './imported.js';
import { importFromRepository } from './repository.js';
import { importFromUrl } from './url.js';

/** At once per organization: each one holds the server waiting on somebody else's. */
const MAX_IMPORTS_AT_ONCE = 2;

const MESSAGES = {
  network_disabled: 'Este servidor no tiene ese destino permitido, así que no se conecta.',
  credential_missing: 'Este servidor no tiene una credencial de Figma para tu organización.',
} as const;

const FAILURES: Partial<Record<ImportErrorCode, string>> = {
  host_not_allowed: 'Ese destino no está permitido en este servidor.',
  address_not_allowed: 'Esa dirección apunta a la red interna, que nunca se permite.',
  not_html: 'Esa dirección no es una página web.',
  too_large: 'Lo que hay ahí es más grande de lo que puede guardar un diseño.',
  too_complex: 'Lo que hay ahí es demasiado complejo para limpiarlo.',
  unsupported_file: 'Solo se importan archivos HTML, CSS, SVG, JSON, Markdown y de texto.',
  repository_not_found: 'El repositorio o el archivo no está, o es privado y este servidor no tiene credencial para leerlo.',
  invalid_address: 'Esa no es la dirección de un archivo de Figma.',
};

export const importFailureMessage = (code: ImportErrorCode): string => FAILURES[code] ?? 'No se pudo completar la importación.';

/** Where each source is fetched from; `null` for the one that fetches nothing. */
export function importHost(request: DesignImportRequest): string | null {
  if (request.source === 'capture') return null;
  if (request.source === 'repository') return 'api.github.com';
  if (request.source === 'figma') return 'api.figma.com';
  return new URL(request.url).hostname;
}

/** A literal address or a local name: said apart, because no list of destinations would allow it. */
const INTERNAL_LOOKING = /^(localhost|\[.*\]|\d+\.\d+\.\d+\.\d+|.*\.(local|internal))$/i;

/** The egress imports go out by: the one that takes `*`, as any public host. */
export function createImportEgress(env: ServerEnv, log?: EgressOptions['log']): Egress {
  return createEgress({ allowedHosts: env.imports?.allowedHosts, wildcard: true, log });
}

export interface ImportContext {
  org: { id: string; slug: string };
  project: { id: string };
  userId: string;
  repos: OrgRepositories;
}

export function createImporter({ pool, env, egress }: { pool: Pool; env: ServerEnv; egress: Egress }) {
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

  /** Why this request cannot even be tried, in the person's words; nothing is sent to find out. */
  function refusal(request: DesignImportRequest, orgSlug: string): string | null {
    const offered = capability(request.source, orgSlug);
    if (!offered.available) return offered.message;
    const host = importHost(request);
    if (host === null || egress.allows(host)) return null;
    return importFailureMessage(INTERNAL_LOOKING.test(host) ? 'address_not_allowed' : 'host_not_allowed');
  }

  async function gather(context: ImportContext, request: DesignImportRequest): Promise<{ imported: ImportedDesign; conversationId?: string }> {
    const { org, project, userId, repos } = context;
    return oneOfFew(org.id, async () => {
      if (request.source === 'url') return { imported: await importFromUrl(egress, request.url) };
      if (request.source === 'repository') return { imported: await importFromRepository(egress, request, credential(org.slug, 'githubToken')) };
      if (request.source === 'figma') return { imported: await importFromFigma(egress, request.fileUrl, credential(org.slug, 'figmaToken')!) };
      // Only a file of a conversation of one's own, in this project.
      const file = z.uuid().safeParse(request.attachmentId).success ? await repos.attachments.read(request.attachmentId) : null;
      const conversation = file && (await repos.agent.conversations.findById(file.conversationId));
      if (!file || !conversation || conversation.ownerId !== userId || conversation.projectId !== project.id) throw new NotFoundError();
      return { imported: importFromCapture(file), conversationId: conversation.id };
    });
  }

  /** The design and its files, or neither: a file the store refuses is found out before the design is made. */
  async function create({ org, project, userId, repos }: ImportContext, imported: Pick<ImportedDesign, 'title' | 'files'>, conversationId?: string) {
    assertStorable(imported.files);
    const design = await repos.designs.create({ projectId: project.id, conversationId, title: imported.title, kind: 'landing', createdBy: userId });
    const store = createDesignStore(pool, org.id);
    for (const file of imported.files) {
      await store.writeFile(design.id, { ...file, expectedVersion: null }, { createdBy: userId, origin: 'manual', summary: 'Importado' });
    }
    return design;
  }

  return { capability, refusal, gather, create };
}

export type Importer = ReturnType<typeof createImporter>;
export { ImportError };
