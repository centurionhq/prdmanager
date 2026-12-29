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

/**
 * A named control replaces the property of the same name on its form, and a named image the one on the
 * document: what is read of a screen is read through the DOM's own definitions.
 */
const own = <T>(prototype: object, property: string, of: object): T => Object.getOwnPropertyDescriptor(prototype, property)!.get!.call(of) as T;
const parentOf = (element: Element): Element | null => own(Node.prototype, 'parentElement', element);
const attribute = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);
const isLayer = (element: Element): boolean => Element.prototype.matches.call(element, LAYERED);

export function layersOf(html: string): Layer[] {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const body = own<HTMLElement>(Document.prototype, 'body', page);
  const found = [...Element.prototype.querySelectorAll.call(body, LAYERED)].slice(0, ROWS_MAX);
  return found.map((element) => {
    const id = attribute(element, 'data-cn-id')!;
    const tag = own<string>(Element.prototype, 'localName', element);
    let depth = 0;
    for (let up = parentOf(element); up; up = parentOf(up)) if (up !== body && isLayer(up)) depth += 1;
    // Only an element of words is told apart by what it says.
    const words = Element.prototype.querySelector.call(element, LAYERED) ? '' : (attribute(element, 'alt') ?? own<string | null>(Node.prototype, 'textContent', element) ?? '').replace(/\s+/g, ' ').trim();
    const short = words.length > TEXT_MAX ? `${words.slice(0, TEXT_MAX)}…` : words;
    const kind = NAMES[tag] ?? 'Contenedor';
    return { id, depth, name: short ? `${kind} «${short}»` : kind, label: selectedElement({ type: 'select', elementId: id, tag, text: words, session: '' }).label };
  });
}
