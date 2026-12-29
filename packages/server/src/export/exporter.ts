/**
 * What a design can be exported to on this server, and asking for it (SDD-155; WO-1072). The routes and the
 * conversation's card ask through here, so both refuse the same things for the same reasons.
 */
import { exportNeedsRenderer, type ExportCapability, type ExportFormat, type ExportRequest } from '@prdm/contracts';
import type { AgentJobRecord, DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { ConflictError } from '../errors.js';
import type { RenderService } from '../render/service.js';
import { enqueueExport } from './export-job.js';

/** The formats this server makes; the others of the contract are not built yet. */
export const OFFERED_EXPORTS: readonly ExportFormat[] = ['html', 'zip', 'react', 'markdown', 'png', 'pdf', 'pptx'];

const REASONS = {
  isolation_unavailable: 'Este servidor no puede dibujar el diseño de forma aislada, así que no lo dibuja.',
  no_document: 'El diseño no está asociado a ningún documento.',
  not_a_deck: 'Solo una presentación se exporta a este formato.',
} as const;

export function createExporter({ pool, renderer }: { pool: Pool; renderer: RenderService }) {
  async function capabilities(design: DesignRecord): Promise<ExportCapability[]> {
    const canRender = await renderer.available();
    return OFFERED_EXPORTS.map((format) => {
      const reason =
        format === 'pptx' && design.kind !== 'deck' ? 'not_a_deck' : format === 'markdown' && !design.documentId ? 'no_document' : exportNeedsRenderer(format) && !canRender ? 'isolation_unavailable' : null;
      return reason ? { format, available: false, reason, message: REASONS[reason] } : { format, available: true };
    });
  }

  /** Why this format cannot be had of this design, in the person's words; `null` if it can. */
  async function refusal(design: DesignRecord, format: ExportFormat): Promise<string | null> {
    const offered = (await capabilities(design)).find((entry) => entry.format === format);
    if (!offered) return 'Este servidor todavía no genera ese formato. Genera HTML, ZIP, componente React, Markdown, imagen PNG, PDF y PPTX.';
    return offered.available ? null : offered.message;
  }

  async function ask(orgId: string, design: DesignRecord, request: ExportRequest, requestedBy: string): Promise<AgentJobRecord> {
    const refused = await refusal(design, request.format);
    if (refused) throw new ConflictError(refused);
    return enqueueExport(pool, orgId, { designId: design.id, request, requestedBy });
  }

  return { capabilities, refusal, ask };
}

export type Exporter = ReturnType<typeof createExporter>;
