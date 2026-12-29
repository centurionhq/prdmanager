/**
 * What a design can be exported to on this server, and asking for it (SDD-155; WO-1072). The routes and the
 * conversation's card ask through here, so both refuse the same things for the same reasons.
 */
import { can, exportFormatSchema, exportNeedsEdit, exportNeedsRenderer, type ExportCapability, type ExportFormat, type ExportRequest, type PermissionSubject } from '@prdm/contracts';
import type { AgentJobRecord, DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { ConflictError, ForbiddenError } from '../errors.js';
import type { RenderService } from '../render/service.js';
import { enqueueExport } from './export-job.js';

const NO_VIDEO = 'Exportar video está deshabilitado: falta aislamiento.';
const REASONS = {
  isolation_unavailable: 'Este servidor no puede dibujar el diseño de forma aislada, así que no lo dibuja.',
  no_document: 'El diseño no está asociado a ningún documento.',
  needs_edit: 'Solo quien puede editar el proyecto exporta video.',
  not_a_deck: 'Solo una presentación se exporta a este formato.',
} as const;

export function createExporter({ pool, renderer }: { pool: Pool; renderer: RenderService }) {
  async function capabilities(design: DesignRecord, subject: PermissionSubject): Promise<ExportCapability[]> {
    const canRender = await renderer.available();
    const canRecord = canRender && (await renderer.canRecord());
    return exportFormatSchema.options.map((format) => {
      const allowed = !exportNeedsEdit(format) || can(subject, 'edit_document');
      const reason = !allowed
        ? 'needs_edit'
        : format === 'pptx' && design.kind !== 'deck' ? 'not_a_deck' : format === 'markdown' && !design.documentId ? 'no_document' : exportNeedsRenderer(format) && !(format === 'webm' ? canRecord : canRender) ? 'isolation_unavailable' : null;
      const message = reason === 'isolation_unavailable' && format === 'webm' ? NO_VIDEO : reason && REASONS[reason];
      return reason ? { format, available: false, reason, message: message! } : { format, available: true };
    });
  }

  /** Why this format cannot be had of this design, in the person's words; `null` if it can. */
  async function refusal(design: DesignRecord, format: ExportFormat, subject: PermissionSubject): Promise<string | null> {
    const offered = (await capabilities(design, subject)).find((entry) => entry.format === format)!;
    return offered.available ? null : offered.message;
  }

  async function ask(orgId: string, design: DesignRecord, request: ExportRequest, requestedBy: string, subject: PermissionSubject): Promise<AgentJobRecord> {
    if (exportNeedsEdit(request.format) && !can(subject, 'edit_document')) throw new ForbiddenError();
    const refused = await refusal(design, request.format, subject);
    if (refused) throw new ConflictError(refused);
    return enqueueExport(pool, orgId, { designId: design.id, request, requestedBy });
  }

  return { capabilities, refusal, ask };
}

export type Exporter = ReturnType<typeof createExporter>;
