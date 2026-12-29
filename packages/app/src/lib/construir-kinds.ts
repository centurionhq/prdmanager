/** How the app names each kind that is created from the chat. */
import type { ConstruirDocumentKind } from '@prdm/contracts';

export interface ConstruirKindCopy {
  /** The chip on Construir's entry. */
  readonly chip: string;
  /** The heading of the card that proposes it. */
  readonly heading: string;
  /** What follows «creá el borrador». */
  readonly draftOf: string;
}

export const CONSTRUIR_KINDS: Readonly<Record<ConstruirDocumentKind, ConstruirKindCopy>> = {
  BC: { chip: 'Caso de negocio', heading: 'Esto es un caso de negocio', draftOf: 'del caso de negocio' },
  PRD: { chip: 'PRD', heading: 'Esto es un PRD', draftOf: 'del PRD' },
  MRD: { chip: 'Mercado', heading: 'Esto es un análisis de mercado', draftOf: 'del análisis de mercado' },
  FR: { chip: 'Feature request', heading: 'Esto es un feature request', draftOf: 'del feature request' },
  SDD: { chip: 'Diseño técnico', heading: 'Esto es un diseño técnico', draftOf: 'del diseño técnico' },
  ADR: { chip: 'Decisión', heading: 'Esto es una decisión de arquitectura', draftOf: 'de la decisión de arquitectura' },
  ART: { chip: 'Artefacto', heading: 'Esto es un artefacto', draftOf: 'del artefacto' },
};
