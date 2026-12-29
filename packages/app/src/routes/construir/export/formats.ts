import type { ExportFormat, ExportViewport } from '@prdm/contracts';

export const FORMAT_LABELS: Readonly<Record<ExportFormat, string>> = {
  html: 'HTML autocontenido',
  zip: 'ZIP',
  markdown: 'Markdown',
  png: 'Imagen PNG (3 tamaños)',
  pdf: 'PDF',
  pptx: 'PPTX (sólo decks)',
  react: 'Componente React',
  handoff: 'Paquete de entrega',
  webm: 'Video WebM (hasta 30 s y 20 MB)',
};

export const VIEWPORT_LABELS: Readonly<Record<ExportViewport, string>> = { desktop: 'Escritorio (1440 px)', tablet: 'Tableta (834 px)', mobile: 'Celular (375 px)' };

export const shortLabel = (format: ExportFormat): string => (format === 'png' ? 'Imagen PNG' : FORMAT_LABELS[format]);
