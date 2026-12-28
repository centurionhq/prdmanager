/**
 * Centurion's bridge (ADR-013 D4/D8, WO-927): the only script a design's preview runs. It tells the app which
 * element was picked and which screen a link leads to, over the `MessageChannel` the app hands it.
 *
 * The markup around it is hostile and shadows what a script reads by name from the document or a form
 * (`<img name="querySelector">`, `<input name="getAttribute">`), so it runs before any of it is parsed and
 * takes from the prototypes everything it will use (learning test `preview-bridge.spec.ts`).
 */
import { DESIGN_BRIDGE_TEXT_MAX } from '@prdm/contracts';
import { parseDesignHtml } from '../design/parse.js';

const SELECTED = 'data-cn-selected';
const OUTLINE = `<style>[${SELECTED}]{outline:2px solid #2563eb!important;outline-offset:2px}</style>`;

const source = (appOrigin: string): string => `(() => {
  const bound = (method) => Function.prototype.call.bind(method);
  const get = (prototype, property) => bound(Object.getOwnPropertyDescriptor(prototype, property).get);
  const listen = bound(EventTarget.prototype.addEventListener);
  const unlisten = bound(EventTarget.prototype.removeEventListener);
  const post = bound(MessagePort.prototype.postMessage);
  const find = bound(Document.prototype.querySelector);
  const closest = bound(Element.prototype.closest);
  const getAttribute = bound(Element.prototype.getAttribute);
  const setAttribute = bound(Element.prototype.setAttribute);
  const removeAttribute = bound(Element.prototype.removeAttribute);
  const tagName = get(Element.prototype, 'localName');
  const readText = get(Node.prototype, 'textContent');
  const data = get(MessageEvent.prototype, 'data');
  const origin = get(MessageEvent.prototype, 'origin');
  const sender = get(MessageEvent.prototype, 'source');
  const ports = get(MessageEvent.prototype, 'ports');
  const page = window.document;
  const app = window.parent;
  const ID = /^[A-Za-z0-9_-]{1,64}$/;
  let port;
  let session;
  let selected;

  const send = (message) => post(port, { ...message, session });

  const highlight = (element) => {
    if (selected) removeAttribute(selected, '${SELECTED}');
    selected = element;
    if (selected) setAttribute(selected, '${SELECTED}', '');
  };

  const command = (event) => {
    const message = data(event);
    if (message?.type !== 'highlight') return;
    const id = message.elementId;
    highlight(typeof id === 'string' && ID.test(id) ? find(page, '[data-cn-id="' + id + '"]') : null);
  };

  const init = (event) => {
    if (sender(event) !== app || origin(event) !== ${JSON.stringify(appOrigin).replaceAll('<', '\\u003c')}) return;
    const message = data(event);
    if (message?.type !== 'cn-init' || !ports(event)[0]) return;
    unlisten(window, 'message', init);
    port = ports(event)[0];
    session = message.session;
    listen(port, 'message', command);
    MessagePort.prototype.start.call(port);
    send({ type: 'ready' });
  };
  listen(window, 'message', init);

  listen(window, 'click', (event) => {
    if (!(event.target instanceof Element)) return;
    const link = closest(event.target, 'a');
    const screen = link && getAttribute(link, 'data-cn-href');
    // A link goes nowhere by itself: a fragment may scroll, anything else is for the app to open.
    if (link && (screen || getAttribute(link, 'href') === '#')) event.preventDefault();
    if (!port) return;
    if (screen) return send({ type: 'navigate', path: screen });
    const element = closest(event.target, '[data-cn-id]');
    const id = element && getAttribute(element, 'data-cn-id');
    if (!id || !ID.test(id)) return;
    // A label would click its control next, and that would be picked instead.
    if (closest(event.target, 'label') && !closest(event.target, 'input, select, textarea, button')) event.preventDefault();
    highlight(element);
    send({ type: 'select', elementId: id, tag: tagName(element), text: readText(element).trim().slice(0, ${DESIGN_BRIDGE_TEXT_MAX}) });
  }, true);
})();`;

export interface BridgeOptions {
  /** The one of this response's `script-src`. */
  nonce: string;
  /** The only origin whose port is taken. */
  appOrigin: string;
  /** Where the bridge goes, from {@link bridgeOffset}, when the same page is served again. */
  at?: number;
}

const isHttpOrigin = (value: string): boolean => /^https?:\/\//.test(value) && URL.canParse(value) && new URL(value).origin === value;

/** Right inside the head of `html`, and where the head closes. Only a parse tells: an attribute value may spell `</head>`. */
export function pageOffsets(html: string): { at: number; headEnd: number } {
  const root = parseDesignHtml(html, { sourceCodeLocationInfo: true }).childNodes.find((node) => node.nodeName === 'html');
  const head = root && 'childNodes' in root ? root.childNodes.find((node) => node.nodeName === 'head') : undefined;
  const location = head?.sourceCodeLocation && 'startTag' in head.sourceCodeLocation ? head.sourceCodeLocation : undefined;
  const at = location?.startTag?.endOffset;
  if (at === undefined) throw new Error('the page has no head: sanitize it first');
  return { at, headEnd: location?.endTag?.startOffset ?? at };
}

/** Where the bridge goes: finding it takes a parse. */
export const bridgeOffset = (html: string): number => pageOffsets(html).at;

/** `html`, as the sanitizer wrote it, with the bridge as the first thing in its head. */
export function withBridge(html: string, { nonce, appOrigin, at = bridgeOffset(html) }: BridgeOptions): string {
  if (!/^[A-Za-z0-9+/_-]{8,128}={0,2}$/.test(nonce)) throw new Error('the nonce must be base64');
  if (!isHttpOrigin(appOrigin)) throw new Error('the app origin must be an http(s) origin');
  return `${html.slice(0, at)}<script nonce="${nonce}">${source(appOrigin)}</script>${OUTLINE}${html.slice(at)}`;
}
