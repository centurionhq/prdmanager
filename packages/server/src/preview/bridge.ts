/**
 * Centurion's bridge (ADR-013 D4/D8, WO-927): the only script a design's preview runs. It tells the app which
 * element was picked and which screen a link leads to, over the `MessageChannel` the app hands it. For the
 * board (ADR-016 D3, WO-1124..1126) it also forwards the gestures that move the view, says how tall the content
 * is and where the elements the app asks about are. None of it runs an action.
 *
 * The markup around it is hostile and shadows what a script reads by name from the document or a form
 * (`<img name="querySelector">`, `<input name="getAttribute">`), so it runs before any of it is parsed and
 * takes from the prototypes everything it will use (`design-hostile.spec.ts` holds it to that).
 */
import { DESIGN_BRIDGE_COORDINATE_MAX, DESIGN_BRIDGE_DELTA_MAX, DESIGN_BRIDGE_HEIGHT_MAX, DESIGN_BRIDGE_RECTS_MAX, DESIGN_BRIDGE_TEXT_MAX } from '@prdm/contracts';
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
  const cancel = bound(Event.prototype.preventDefault);
  const deltaX = get(WheelEvent.prototype, 'deltaX');
  const deltaY = get(WheelEvent.prototype, 'deltaY');
  const deltaMode = get(WheelEvent.prototype, 'deltaMode');
  const pointX = get(MouseEvent.prototype, 'clientX');
  const pointY = get(MouseEvent.prototype, 'clientY');
  const ctrlKey = get(MouseEvent.prototype, 'ctrlKey');
  const metaKey = get(MouseEvent.prototype, 'metaKey');
  const shiftKey = get(MouseEvent.prototype, 'shiftKey');
  const keyOf = get(KeyboardEvent.prototype, 'key');
  const rootOf = get(Document.prototype, 'documentElement');
  const bodyOf = get(Document.prototype, 'body');
  const scrollHeight = get(Element.prototype, 'scrollHeight');
  const boxOf = bound(Element.prototype.getBoundingClientRect);
  const boxX = get(DOMRectReadOnly.prototype, 'x');
  const boxY = get(DOMRectReadOnly.prototype, 'y');
  const boxWidth = get(DOMRectReadOnly.prototype, 'width');
  const boxHeight = get(DOMRectReadOnly.prototype, 'height');
  const Observer = ResizeObserver;
  const observe = bound(ResizeObserver.prototype.observe);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const { stringify } = JSON;
  const { min, max, ceil, round } = Math;
  const page = window.document;
  const app = window.parent;
  const ID = /^[A-Za-z0-9_-]{1,64}$/;
  let port;
  let session;
  let selected;

  const send = (message) => post(port, { ...message, session });
  const within = (value, limit) => max(-limit, min(limit, value)) || 0;
  const delta = (value) => within(value, ${DESIGN_BRIDGE_DELTA_MAX});
  const coordinate = (value) => within(round(value * 100) / 100, ${DESIGN_BRIDGE_COORDINATE_MAX});
  const element = (id) => find(page, '[data-cn-id="' + id + '"]');

  const highlight = (next) => {
    if (selected) removeAttribute(selected, '${SELECTED}');
    selected = next;
    if (selected) setAttribute(selected, '${SELECTED}', '');
  };

  let wanted = [];
  let placed = '';
  const place = (always) => {
    const rects = [];
    for (let i = 0; i < wanted.length; i += 1) {
      const found = element(wanted[i]);
      if (!found) continue;
      const box = boxOf(found);
      rects[rects.length] = { elementId: wanted[i], x: coordinate(boxX(box)), y: coordinate(boxY(box)), width: coordinate(boxWidth(box)), height: coordinate(boxHeight(box)) };
    }
    const now = stringify(rects);
    if (!always && now === placed) return;
    placed = now;
    send({ type: 'rects', rects });
  };

  let reported = 0;
  let viewport = 0;
  let width = 0;
  const measure = () => {
    const height = max(1, min(${DESIGN_BRIDGE_HEIGHT_MAX}, ceil(scrollHeight(rootOf(page)))));
    const tall = window.innerHeight;
    const wide = window.innerWidth;
    // A screen sized in vh grows with its frame: answering that growth would never end.
    const follows = wide === width && tall > viewport && height - reported >= tall - viewport;
    // A new width is answered even with the same height: the app starts that frame over.
    if (!follows && (height !== reported || wide !== width)) send({ type: 'height', height });
    reported = height;
    viewport = tall;
    width = wide;
  };

  let scheduled = false;
  const changed = () => {
    if (scheduled) return;
    scheduled = true;
    nextFrame(() => {
      scheduled = false;
      measure();
      if (wanted.length) place(false);
    });
  };

  const watch = () => {
    const observer = new Observer(changed);
    observe(observer, rootOf(page));
    if (bodyOf(page)) observe(observer, bodyOf(page));
    for (const type of ['resize', 'scroll', 'load', 'toggle', 'change', 'click']) listen(window, type, changed, true);
    changed();
  };

  const command = (event) => {
    const message = data(event);
    if (message?.type === 'highlight') {
      const id = message.elementId;
      highlight(typeof id === 'string' && ID.test(id) ? element(id) : null);
      return;
    }
    if (message?.type !== 'measure' || !Array.isArray(message.elementIds)) return;
    wanted = message.elementIds.filter((id) => typeof id === 'string' && ID.test(id)).slice(0, ${DESIGN_BRIDGE_RECTS_MAX});
    place(true);
  };

  // One message per animation frame, with everything the wheel moved since the last one.
  let turned;
  listen(window, 'wheel', (event) => {
    if (!port) return;
    // Keeps the browser from scrolling the screen or zooming the page: the app moves the view instead.
    cancel(event);
    const unit = deltaMode(event) === 1 ? 16 : deltaMode(event) === 2 ? 800 : 1;
    if (!turned) {
      turned = { type: 'wheel', dx: 0, dy: 0 };
      nextFrame(() => {
        send(turned);
        turned = undefined;
      });
    }
    turned.dx = delta(turned.dx + deltaX(event) * unit);
    turned.dy = delta(turned.dy + deltaY(event) * unit);
    turned.x = coordinate(pointX(event));
    turned.y = coordinate(pointY(event));
    turned.ctrl = ctrlKey(event);
    turned.meta = metaKey(event);
    turned.shift = shiftKey(event);
  }, { passive: false, capture: true });

  let spaceHeld = false;
  const space = (down) => {
    if (spaceHeld === down) return;
    spaceHeld = down;
    send({ type: 'space', down });
  };
  const typing = (event) => event.target instanceof Element && closest(event.target, 'input, textarea, select, [contenteditable]');
  listen(window, 'keydown', (event) => {
    if (!port) return;
    const key = keyOf(event);
    if (key === 'Escape') return send({ type: 'escape' });
    if (key !== ' ' || typing(event)) return;
    cancel(event);
    space(true);
  }, true);
  listen(window, 'keyup', (event) => {
    if (port && keyOf(event) === ' ') space(false);
  }, true);
  // Without capture: only the window's own blur, not every element's.
  listen(window, 'blur', () => port && space(false));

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
    watch();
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
    const picked = closest(event.target, '[data-cn-id]');
    const id = picked && getAttribute(picked, 'data-cn-id');
    if (!id || !ID.test(id)) return;
    // A label would click its control next, and that would be picked instead.
    if (closest(event.target, 'label') && !closest(event.target, 'input, select, textarea, button')) event.preventDefault();
    highlight(picked);
    send({ type: 'select', elementId: id, tag: tagName(picked), text: readText(picked).trim().slice(0, ${DESIGN_BRIDGE_TEXT_MAX}) });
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
