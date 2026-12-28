/**
 * Importing a Figma file (SDD-155; WO-1085): read through its API by the single egress with a token only the
 * server holds. Frames, rectangles and text become static boxes; every value written is a checked number or
 * escaped text, so nothing in the file can add markup or style of its own.
 */
import { z } from 'zod';
import type { Egress } from '../net/egress.js';
import { assertFits, designTitle, ImportError, type ImportedDesign } from './imported.js';
import { fetchThrough } from './url.js';

const MAX_NODES = 2_000;
const MAX_DEPTH = 8;

const finite = z.number().finite().min(-100_000).max(100_000);
const color = z.object({ r: z.number().min(0).max(1), g: z.number().min(0).max(1), b: z.number().min(0).max(1), a: z.number().min(0).max(1).optional() });
/** Anything odd in one field drops that field, not the file. */
const nodeSchema = z.object({
  type: z.string(),
  characters: z.string().max(20_000).optional().catch(undefined),
  absoluteBoundingBox: z.object({ x: finite, y: finite, width: finite, height: finite }).optional().catch(undefined),
  fills: z.array(z.object({ type: z.string(), visible: z.boolean().optional(), color: color.optional() })).optional().catch(undefined),
  style: z.object({ fontSize: finite.optional(), fontWeight: finite.optional() }).optional().catch(undefined),
  cornerRadius: finite.optional().catch(undefined),
  children: z.array(z.unknown()).optional().catch(undefined),
});
type FigmaNode = z.infer<typeof nodeSchema>;

const BOXES = new Set(['FRAME', 'GROUP', 'RECTANGLE', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION', 'TEXT']);

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const px = (value: number) => `${Math.round(value * 100) / 100}px`;
const rgba = ({ r, g, b, a = 1 }: z.infer<typeof color>) => `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${Math.round(a * 100) / 100})`;

interface Walk {
  nodes: number;
  skipped: number;
}

function render(input: unknown, origin: { x: number; y: number } | null, depth: number, walk: Walk): string {
  const parsed = nodeSchema.safeParse(input);
  const node: FigmaNode | null = parsed.success ? parsed.data : null;
  const box = node?.absoluteBoundingBox;
  if (!node || !box || !BOXES.has(node.type) || depth > MAX_DEPTH || walk.nodes >= MAX_NODES) {
    walk.skipped += 1;
    return '';
  }
  walk.nodes += 1;
  const fill = node.fills?.find((entry) => entry.type === 'SOLID' && entry.visible !== false)?.color;
  const style = [
    origin ? `position:absolute;left:${px(box.x - origin.x)};top:${px(box.y - origin.y)}` : 'position:relative',
    `width:${px(box.width)};height:${px(box.height)}`,
    fill ? `${node.type === 'TEXT' ? 'color' : 'background'}:${rgba(fill)}` : '',
    node.cornerRadius ? `border-radius:${px(node.cornerRadius)}` : '',
    node.style?.fontSize ? `font-size:${px(node.style.fontSize)}` : '',
    node.style?.fontWeight ? `font-weight:${Math.round(node.style.fontWeight)}` : '',
  ]
    .filter(Boolean)
    .join(';');
  const content = node.type === 'TEXT' ? escape(node.characters ?? '') : (node.children ?? []).map((child) => render(child, box, depth + 1, walk)).join('');
  return `<div style="${style}">${content}</div>`;
}

const fileSchema = z.object({ name: z.string().catch('Figma'), document: z.object({ children: z.array(z.object({ children: z.array(z.unknown()).catch([]) })) }) });

function fileKey(fileUrl: string): string {
  const match = URL.canParse(fileUrl) ? /^\/(?:file|design)\/([A-Za-z0-9]{1,128})(?:\/|$)/.exec(new URL(fileUrl).pathname) : null;
  if (!match) throw new ImportError('invalid_address');
  return match[1]!;
}

export async function importFromFigma(egress: Egress, fileUrl: string, token: string): Promise<ImportedDesign> {
  const response = await fetchThrough(egress, `https://api.figma.com/v1/files/${fileKey(fileUrl)}?depth=${MAX_DEPTH}`, {
    secretHeaders: { 'x-figma-token': token },
    maxBytes: 10 * 1024 * 1024,
  });
  let file: z.infer<typeof fileSchema>;
  try {
    file = fileSchema.parse(JSON.parse(response.body.toString('utf8')));
  } catch {
    throw new ImportError('unreadable');
  }
  const walk: Walk = { nodes: 0, skipped: 0 };
  const frames = (file.document.children[0]?.children ?? []).map((frame) => render(frame, null, 0, walk)).join('\n');
  const title = designTitle(file.name, 'Figma');
  const html = `<!DOCTYPE html>\n<html lang="es">\n<head><meta charset="utf-8"><title>${escape(title)}</title><style>body{margin:0;padding:24px;display:flex;flex-wrap:wrap;gap:24px;font-family:sans-serif}div{overflow:hidden;white-space:pre-wrap}</style></head>\n<body>\n${frames}\n</body>\n</html>\n`;
  return {
    title,
    files: [{ path: 'index.html', content: assertFits(html) }],
    notes: [
      'La conversión es aproximada: marcos, rectángulos y texto de la primera página, sin imágenes, vectores ni efectos.',
      ...(walk.skipped > 0 ? [`Quedaron fuera ${walk.skipped} elementos que no se pueden convertir.`] : []),
    ],
  };
}
