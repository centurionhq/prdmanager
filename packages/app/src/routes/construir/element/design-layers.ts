/** The layers of a screen, from its source: the elements that have an id, named as the person would (WO-954). */
import type { LayerRow } from '../../../components/LayerTree/LayerTree.js';
import { selectedElement } from '../../../components/DesignPreview/preview-protocol.js';

/** A screen is untrusted and can be large: the tree stops here. */
const ROWS_MAX = 500;
const TEXT_MAX = 40;
/** The marks inside a text are not layers. */
const LAYERED = '[data-cn-id]:not(br, b, i, u, em, strong)';

export interface Layer extends LayerRow {
  /** As the composer's chip names a picked element. */
  readonly label: string;
}

const NAMES: Readonly<Record<string, string>> = { a: 'Enlace', button: 'Botón', img: 'Imagen', p: 'Texto', span: 'Texto', li: 'Ítem', ul: 'Lista', ol: 'Lista', table: 'Tabla', h1: 'Título', h2: 'Título', h3: 'Título', h4: 'Título', nav: 'Navegación', header: 'Encabezado', footer: 'Pie', form: 'Formulario', input: 'Campo', select: 'Campo', textarea: 'Campo' };

export function layersOf(html: string): Layer[] {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const found = [...page.body.querySelectorAll(LAYERED)].slice(0, ROWS_MAX);
  return found.map((element) => {
    const id = element.getAttribute('data-cn-id')!;
    const tag = element.tagName.toLowerCase();
    let depth = 0;
    for (let up = element.parentElement; up; up = up.parentElement) if (up !== page.body && up.matches(LAYERED)) depth += 1;
    // Only an element of words is told apart by what it says.
    const words = element.querySelector(LAYERED) ? '' : (element.getAttribute('alt') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
    const short = words.length > TEXT_MAX ? `${words.slice(0, TEXT_MAX)}…` : words;
    const kind = NAMES[tag] ?? 'Contenedor';
    return { id, depth, name: short ? `${kind} «${short}»` : kind, label: selectedElement({ type: 'select', elementId: id, tag, text: words, session: '' }).label };
  });
}
