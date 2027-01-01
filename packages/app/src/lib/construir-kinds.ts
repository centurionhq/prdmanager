/** How the app names each kind that is created from the chat. */
import type { ConstruirDocumentKind } from '@prdm/contracts';
import { defineMessages } from '../i18n/messages.js';

export interface ConstruirKindCopy {
  /** The chip on Construir's entry. */
  readonly chip: string;
  /** The heading of the card that proposes it. */
  readonly heading: string;
}

const messages = defineMessages<Record<ConstruirDocumentKind, ConstruirKindCopy>>({
  es: {
    BC: { chip: 'Caso de negocio', heading: 'Esto es un caso de negocio' },
    PRD: { chip: 'PRD', heading: 'Esto es un PRD' },
    MRD: { chip: 'Mercado', heading: 'Esto es un análisis de mercado' },
    FR: { chip: 'Feature request', heading: 'Esto es un feature request' },
    SDD: { chip: 'Diseño técnico', heading: 'Esto es un diseño técnico' },
    ADR: { chip: 'Decisión', heading: 'Esto es una decisión de arquitectura' },
    ART: { chip: 'Artefacto', heading: 'Esto es un artefacto' },
  },
  en: {
    BC: { chip: 'Business case', heading: 'This is a business case' },
    PRD: { chip: 'PRD', heading: 'This is a PRD' },
    MRD: { chip: 'Market', heading: 'This is a market analysis' },
    FR: { chip: 'Feature request', heading: 'This is a feature request' },
    SDD: { chip: 'Technical design', heading: 'This is a technical design' },
    ADR: { chip: 'Decision', heading: 'This is an architecture decision' },
    ART: { chip: 'Artifact', heading: 'This is an artifact' },
  },
  zh: {
    BC: { chip: '商业论证', heading: '这是一个商业论证' },
    PRD: { chip: 'PRD', heading: '这是一份 PRD' },
    MRD: { chip: '市场', heading: '这是一份市场分析' },
    FR: { chip: '功能请求', heading: '这是一个功能请求' },
    SDD: { chip: '技术设计', heading: '这是一份技术设计' },
    ADR: { chip: '决策', heading: '这是一项架构决策' },
    ART: { chip: '资料', heading: '这是一个资料' },
  },
});

/** Read through getters: the words follow the person's language. */
const copyOf = (kind: ConstruirDocumentKind): ConstruirKindCopy => ({
  get chip() {
    return messages()[kind].chip;
  },
  get heading() {
    return messages()[kind].heading;
  },
});

export const CONSTRUIR_KINDS: Readonly<Record<ConstruirDocumentKind, ConstruirKindCopy>> = {
  BC: copyOf('BC'),
  PRD: copyOf('PRD'),
  MRD: copyOf('MRD'),
  FR: copyOf('FR'),
  SDD: copyOf('SDD'),
  ADR: copyOf('ADR'),
  ART: copyOf('ART'),
};
