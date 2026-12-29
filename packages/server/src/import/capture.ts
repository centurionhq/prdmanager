/**
 * Importing a capture (SDD-155; WO-1084): the attached image becomes a layer of reference behind a new design,
 * to trace over. Nothing is read from the image: the model cannot see it.
 */
import type { AttachmentRecord } from '@prdm/db';
import { designTitle, ImportError, type ImportedDesign } from './imported.js';

export function importFromCapture(attachment: Pick<AttachmentRecord, 'name' | 'path' | 'width' | 'height'>): ImportedDesign {
  const { path, width, height } = attachment;
  if (!path) throw new ImportError('unsupported_file');
  const html = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>Sobre una captura</title><style>body{margin:0}.cn-reference{display:block;width:${width ?? 1440}px;max-width:100%;height:auto;aspect-ratio:${width ?? 16}/${height ?? 9};opacity:.35;pointer-events:none}</style></head>
<body>
<img class="cn-reference" data-cn-reference src="${path}" alt="Captura de referencia">
</body>
</html>
`;
  return {
    title: designTitle(attachment.name.replace(/\.[^.]*$/, ''), 'Captura'),
    files: [{ path: 'index.html', content: html }],
    notes: ['La captura queda de referencia para calcar. El agente no ve imágenes: no interpreta su contenido.'],
  };
}
