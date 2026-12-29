/**
 * A screen's source, parsed (`DOMParser` runs nothing and loads nothing), and read through the DOM's own
 * definitions: a named control replaces the property of the same name on its form, and a named image the one on
 * the document, so asking an element of a screen directly may answer with something the screen put there.
 */
const get = <T>(prototype: object, property: string, of: object): T => Object.getOwnPropertyDescriptor(prototype, property)!.get!.call(of) as T;

export const parseScreen = (source: string): Document => new DOMParser().parseFromString(source, 'text/html');

export const bodyOf = (page: Document): HTMLElement => get(Document.prototype, 'body', page);
export const findIn = (page: Document, selector: string): Element | null => Document.prototype.querySelector.call(page, selector);
export const findAllIn = (page: Document, selector: string): Element[] => [...Document.prototype.querySelectorAll.call(page, selector)];
export const findAllUnder = (element: Element, selector: string): Element[] => [...Element.prototype.querySelectorAll.call(element, selector)];
export const holds = (element: Element, selector: string): boolean => Element.prototype.querySelector.call(element, selector) !== null;
export const matches = (element: Element, selector: string): boolean => Element.prototype.matches.call(element, selector);
export const closest = (element: Element, selector: string): Element | null => Element.prototype.closest.call(element, selector);

export const attribute = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);
export const attributeNames = (element: Element): string[] => Element.prototype.getAttributeNames.call(element);
export const tagOf = (element: Element): string => get(Element.prototype, 'localName', element);
export const typeOf = (node: Node): number => get(Node.prototype, 'nodeType', node);
export const textOf = (node: Node): string => get<string | null>(Node.prototype, 'textContent', node) ?? '';
export const childrenOf = (node: Node): Node[] => [...get<NodeListOf<ChildNode>>(Node.prototype, 'childNodes', node)];
export const parentOf = (element: Element): Element | null => get(Node.prototype, 'parentElement', element);
export const previousOf = (element: Element): Element | null => get(Element.prototype, 'previousElementSibling', element);
export const nextOf = (element: Element): Element | null => get(Element.prototype, 'nextElementSibling', element);
