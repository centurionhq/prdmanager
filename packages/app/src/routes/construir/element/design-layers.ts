/** The layers of a screen, from its source: the elements that have an id, named as the person would (WO-954). */
import type { LayerRow } from '../../../components/LayerTree/LayerTree.js';
import { canvasMessages } from '../../../components/canvas.messages.js';
import { selectedElement } from '../../../components/DesignPreview/preview-protocol.js';
import { attribute, bodyOf, findAllUnder, holds, matches, parentOf, parseScreen, tagOf, textOf } from './screen-dom.js';
import { elementMessages } from './element.messages.js';

/** A screen is untrusted and can be large: the tree stops here. */
const ROWS_MAX = 500;
const TEXT_MAX = 40;
/** The marks inside a text are not layers. */
const LAYERED = '[data-cn-id]:not(br, b, i, u, em, strong)';

export interface Layer extends LayerRow {
  /** As the composer's chip names a picked element. */
  readonly label: string;
}


const isLayer = (element: Element): boolean => matches(element, LAYERED);

export function layersOf(html: string): Layer[] {
  const body = bodyOf(parseScreen(html));
  return findAllUnder(body, LAYERED).slice(0, ROWS_MAX).map((element) => {
    const id = attribute(element, 'data-cn-id')!;
    const tag = tagOf(element);
    let depth = 0;
    for (let up = parentOf(element); up; up = parentOf(up)) if (up !== body && isLayer(up)) depth += 1;
    // Only an element of words is told apart by what it says.
    const words = holds(element, LAYERED) ? '' : (attribute(element, 'alt') ?? textOf(element)).replace(/\s+/g, ' ').trim();
    const short = words.length > TEXT_MAX ? `${words.slice(0, TEXT_MAX)}…` : words;
    // A screen chooses its tags, `constructor` among them.
    const { layers, layerContainer } = elementMessages();
    const kind = Object.hasOwn(layers, tag) ? layers[tag]! : layerContainer;
    return { id, depth, name: short ? canvasMessages().quotedElement(kind, short) : kind, label: selectedElement({ type: 'select', elementId: id, tag, text: words, session: '' }).label };
  });
}
