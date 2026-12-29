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
import {
  DESIGN_BRIDGE_ANCESTORS_MAX,
  DESIGN_BRIDGE_COORDINATE_MAX,
  DESIGN_BRIDGE_DELTA_MAX,
  DESIGN_BRIDGE_HEIGHT_MAX,
  DESIGN_BRIDGE_LOCKED_MAX,
  DESIGN_BRIDGE_RECTS_MAX,
  DESIGN_BRIDGE_RETRY_AFTER_MAX,
  DESIGN_BRIDGE_TEXT_MAX,
  DESIGN_PREVIEW_STYLE_PROPERTIES,
  DESIGN_RICH_TEXT_MAX_RUNS,
} from '@prdm/contracts';
import { parseDesignHtml } from '../design/parse.js';

const SELECTED = 'data-cn-selected';
const CHANGED = 'data-cn-changed';
const OUTLINE = `<style>[${SELECTED}]{outline:2px solid #2563eb!important;outline-offset:2px}[${CHANGED}]{outline:2px solid #1e7f4f!important;outline-offset:2px}[contenteditable]{outline:none;cursor:text;user-select:text!important}</style>`;

const source = (appOrigin: string): string => `(() => {
  const bound = (method) => Function.prototype.call.bind(method);
  const get = (prototype, property) => bound(Object.getOwnPropertyDescriptor(prototype, property).get);
  const listen = bound(EventTarget.prototype.addEventListener);
  const unlisten = bound(EventTarget.prototype.removeEventListener);
  const post = bound(MessagePort.prototype.postMessage);
  const find = bound(Document.prototype.querySelector);
  const findAll = bound(Document.prototype.querySelectorAll);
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
  const every = window.setInterval.bind(window);
  const stopEvery = window.clearInterval.bind(window);
  const clockNow = window.performance.now.bind(window.performance);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const computed = window.getComputedStyle.bind(window);
  const selection = window.getSelection.bind(window);
  const styleOf = get(HTMLElement.prototype, 'style');
  const getValue = bound(CSSStyleDeclaration.prototype.getPropertyValue);
  const setValue = bound(CSSStyleDeclaration.prototype.setProperty);
  const priorityOf = bound(CSSStyleDeclaration.prototype.getPropertyPriority);
  const removeValue = bound(CSSStyleDeclaration.prototype.removeProperty);
  const attributeNames = bound(Element.prototype.getAttributeNames);
  const parentOf = get(Node.prototype, 'parentNode');
  const childrenOf = get(Node.prototype, 'childNodes');
  const nodeType = get(Node.prototype, 'nodeType');
  const append = bound(Node.prototype.appendChild);
  const replaceChildren = bound(Element.prototype.replaceChildren);
  const createElement = bound(Document.prototype.createElement);
  const createText = bound(Document.prototype.createTextNode);
  const cloneNode = bound(Node.prototype.cloneNode);
  const focus = bound(HTMLElement.prototype.focus);
  const select = bound(Selection.prototype.setBaseAndExtent);
  const collapsedOf = get(Selection.prototype, 'isCollapsed');
  const rangeCount = get(Selection.prototype, 'rangeCount');
  const rangeAt = bound(Selection.prototype.getRangeAt);
  // Which prototype of a range holds each of these changes with the browser's version.
  const rangeGet = (property) => {
    let at = Range.prototype;
    while (!Object.getOwnPropertyDescriptor(at, property)) at = Object.getPrototypeOf(at);
    return get(at, property);
  };
  const startNode = rangeGet('startContainer');
  const startAt = rangeGet('startOffset');
  const endNode = rangeGet('endContainer');
  const endAt = rangeGet('endOffset');
  const altKey = get(KeyboardEvent.prototype, 'altKey');
  const keyCtrl = get(KeyboardEvent.prototype, 'ctrlKey');
  const keyMeta = get(KeyboardEvent.prototype, 'metaKey');
  const keyShift = get(KeyboardEvent.prototype, 'shiftKey');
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
    if (editor && next !== editor.target) finish(true);
    if (selected === next) return;
    if (selected) removeAttribute(selected, '${SELECTED}');
    selected = next;
    if (selected) setAttribute(selected, '${SELECTED}', '');
    ranged = false;
    selectionChanged();
  };

  const isElement = (node) => !!node && nodeType(node) === 1;
  const idOf = (node) => {
    const id = isElement(node) ? getAttribute(node, 'data-cn-id') : null;
    return id && ID.test(id) ? id : null;
  };
  let lockedIds = new Set();
  const isLocked = (node) => {
    for (let at = node; isElement(at); at = parentOf(at)) if (lockedIds.has(idOf(at))) return true;
    return false;
  };

  // --- Format inside a block of text ---
  const PLAIN_FORMAT = new Set(['b', 'strong', 'i', 'em', 'u', 'br']);
  const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'figcaption', 'td', 'th', 'button', 'label']);
  /** Whether writing the text again would keep all this element says (as \`rich-text.ts\` decides over the source). */
  const isFormat = (element) => {
    const tag = tagName(element);
    const names = attributeNames(element).filter((name) => name !== 'data-cn-id' && name !== '${SELECTED}' && name !== '${CHANGED}');
    if (PLAIN_FORMAT.has(tag)) return names.length === 0 && onlyFormat(element);
    if (tag === 'a') return names.every((name) => name === 'href' || name === 'data-cn-href') && onlyFormat(element);
    if (tag !== 'span' || names.length !== 1 || names[0] !== 'style') return false;
    return /^\\s*color\\s*:[^;]*;?\\s*$/i.test(getAttribute(element, 'style')) && onlyFormat(element);
  };
  const onlyFormat = (element) => {
    const children = childrenOf(element);
    for (let i = 0; i < children.length; i += 1) {
      const type = nodeType(children[i]);
      if (type !== 3 && (type !== 1 || !(editor && children[i] === editor.wrap ? onlyFormat(children[i]) : isFormat(children[i])))) return false;
    }
    return true;
  };
  /** A click on bold, italic or colored words is a click on the paragraph or title they are part of. */
  const blockOf = (element) => {
    let at = element;
    while (isElement(at) && isFormat(at)) {
      const parent = parentOf(at);
      if (!isElement(parent)) break;
      if (BLOCKS.has(tagName(parent)) && idOf(parent) && onlyFormat(parent)) return parent;
      at = parent;
    }
    return element;
  };

  /** Runs of spaces count as one, as they are shown and as the app reads them from the source. */
  const spaced = (text) => text.replace(/[\\t\\n\\f\\r ]+/g, ' ');
  /** How many characters of \`root\` come before a point of the selection; \`null\` when the point is not in it. */
  const offsetIn = (root, container, offset) => {
    let count = 0;
    let found = null;
    const walk = (node) => {
      if (found !== null) return;
      if (nodeType(node) === 3) {
        if (node === container) found = count + spaced(readText(node).slice(0, offset)).length;
        else count += spaced(readText(node)).length;
        return;
      }
      if (!isElement(node)) return;
      if (tagName(node) === 'br') {
        count += 1;
        return;
      }
      const children = childrenOf(node);
      for (let i = 0; i < children.length; i += 1) {
        if (node === container && i === offset) found = count;
        walk(children[i]);
      }
      if (node === container && found === null) found = count;
    };
    walk(root);
    return found;
  };

  const marksAt = (root, node) => {
    const marks = { bold: false, italic: false, underline: false, color: null };
    for (let at = isElement(node) ? node : parentOf(node); isElement(at) && at !== root; at = parentOf(at)) {
      const tag = tagName(at);
      if (tag === 'b' || tag === 'strong') marks.bold = true;
      if (tag === 'i' || tag === 'em') marks.italic = true;
      if (tag === 'u') marks.underline = true;
      if (tag === 'span' && marks.color === null) marks.color = getValue(styleOf(at), 'color').slice(0, 200) || null;
    }
    return marks;
  };

  let ranged = false;
  const sayRange = () => {
    const id = idOf(selected);
    if (!port || !id) return;
    const chosen = selection();
    let start = null;
    let end = null;
    let from;
    if (chosen && rangeCount(chosen) > 0 && !collapsedOf(chosen) && !isLocked(selected)) {
      const range = rangeAt(chosen, 0);
      from = startNode(range);
      start = offsetIn(selected, from, startAt(range));
      end = offsetIn(selected, endNode(range), endAt(range));
    }
    if (start === null || end === null || end <= start) {
      // Said once: the app forgets the range it had.
      if (ranged) send({ type: 'range', elementId: id, start: 0, end: 0, marks: marksAt(selected, selected), rich: onlyFormat(selected) });
      ranged = false;
      return;
    }
    ranged = true;
    // A selection that starts at the end of a node belongs to what comes after it.
    const first = nodeType(from) === 3 ? from : childrenOf(from)[0] || from;
    send({ type: 'range', elementId: id, start, end, marks: marksAt(selected, first), rich: onlyFormat(selected) });
  };
  let selecting = false;
  function selectionChanged() {
    if (selecting) return;
    selecting = true;
    nextFrame(() => {
      selecting = false;
      sayRange();
    });
  }
  listen(window.document, 'selectionchange', selectionChanged);

  // --- Text written over the screen (WO-950) ---
  const NOT_WRITTEN = new Set(['input', 'textarea', 'select', 'option', 'img']);
  let editor = null;
  /** The text as the app reads it from the source: a break is a line of its own. */
  const written = (node) => {
    if (nodeType(node) === 3) return spaced(readText(node));
    if (!isElement(node)) return '';
    if (tagName(node) === 'br') return '\\n';
    return Array.from(childrenOf(node), written).join('');
  };
  const writtenNow = () => {
    const text = written(editor.wrap);
    // The browser writes a space that would not show as a no-break one.
    return editor.before.includes('\u00a0') ? text : text.replaceAll('\u00a0', ' ');
  };

  function finish(save) {
    const { target, wrap, id, before, kept } = editor;
    const text = writtenNow();
    editor = null;
    replaceChildren(target, ...(save ? Array.from(childrenOf(wrap)) : kept));
    if (!port) return;
    send({ type: 'editing', elementId: id, on: false });
    if (save && text !== before) send({ type: 'edited', elementId: id, before, text });
    changed();
  }

  const start = (target) => {
    const id = idOf(target);
    if (!id || editor || isLocked(target) || NOT_WRITTEN.has(tagName(target)) || !onlyFormat(target) || !readText(target).trim()) return;
    revert(target);
    const chosen = selection();
    // The word the double click selected stays selected: its ends are nodes that only move.
    const range = chosen && rangeCount(chosen) > 0 ? rangeAt(chosen, 0) : null;
    const ends = range && startNode(range) !== target && endNode(range) !== target ? [startNode(range), startAt(range), endNode(range), endAt(range)] : null;
    const kept = Array.from(childrenOf(target), (node) => cloneNode(node, true));
    const wrap = createElement(page, 'span');
    setAttribute(wrap, 'contenteditable', 'plaintext-only');
    setAttribute(wrap, 'spellcheck', 'false');
    for (const node of Array.from(childrenOf(target))) append(wrap, node);
    append(target, wrap);
    editor = { target, wrap, id, kept, before: written(wrap) };
    focus(wrap);
    if (ends && chosen) select(chosen, ...ends);
    // Left without a change it stays open: the bar formats the selected words from outside the frame.
    listen(wrap, 'blur', () => editor && editor.wrap === wrap && writtenNow() !== editor.before && finish(true));
    send({ type: 'editing', elementId: id, on: true });
  };

  // --- A change shown before it is saved ---
  const STYLES = new Set(${JSON.stringify(DESIGN_PREVIEW_STYLE_PROPERTIES)});
  const ATTRIBUTES = new Set(['alt', 'title', 'placeholder', 'aria-label']);
  /** What each previewed element had, to give it back. */
  const before = new Map();
  const remember = (target) => {
    if (before.has(target)) return before.get(target);
    const kept = { style: getAttribute(target, 'style'), children: null, attributes: new Map() };
    before.set(target, kept);
    return kept;
  };
  const restore = (target, name, value) => (value === null ? removeAttribute(target, name) : setAttribute(target, name, value));

  const wrap = (tag, child) => {
    const element = createElement(page, tag);
    append(element, child);
    return element;
  };
  const nodesOf = ({ text, bold, italic, underline, color, href }) => {
    const nodes = createElement(page, 'span');
    String(text).split('\\n').forEach((line, at) => {
      if (at > 0) append(nodes, createElement(page, 'br'));
      append(nodes, createText(page, line));
    });
    let written = nodes;
    if (color) setValue(styleOf(written), 'color', String(color));
    if (underline) written = wrap('u', written);
    if (italic) written = wrap('i', written);
    if (bold) written = wrap('b', written);
    // Shown as a link and leads nowhere: it has no address until it is saved and served again.
    return href ? wrap('a', written) : written;
  };

  const previewOf = (target, message) => {
    if (typeof message.text === 'string' || Array.isArray(message.runs)) {
      const kept = remember(target);
      if (!kept.children) kept.children = Array.from(childrenOf(target));
      const runs = Array.isArray(message.runs) ? message.runs.slice(0, ${DESIGN_RICH_TEXT_MAX_RUNS}) : [{ text: message.text }];
      replaceChildren(target, ...runs.map(nodesOf));
    }
    for (const [name, value] of Object.entries(message.styles || {})) {
      if (!STYLES.has(name) || typeof value !== 'string' || /url\\s*\\(|image|src\\s*\\(|[;{}<>\\\\]/i.test(value)) continue;
      remember(target);
      setValue(styleOf(target), name, value);
    }
    for (const [name, value] of Object.entries(message.attributes || {})) {
      if (!ATTRIBUTES.has(name)) continue;
      const kept = remember(target);
      if (!kept.attributes.has(name)) kept.attributes.set(name, getAttribute(target, name));
      restore(target, name, typeof value === 'string' ? value : null);
    }
  };

  const revert = (target) => {
    const kept = before.get(target);
    if (!kept) return;
    before.delete(target);
    if (kept.children) replaceChildren(target, ...kept.children);
    restore(target, 'style', kept.style);
    for (const [name, value] of kept.attributes) restore(target, name, value);
  };

  const inspect = (target) => {
    const style = computed(target);
    const styles = {};
    for (const name of STYLES) styles[name] = String(getValue(style, name)).slice(0, 2000);
    const attributes = {};
    for (const name of ATTRIBUTES) {
      const value = getAttribute(target, name);
      if (value !== null) attributes[name] = value.slice(0, 2000);
    }
    const ancestors = [];
    for (let at = parentOf(target); isElement(at) && ancestors.length < ${DESIGN_BRIDGE_ANCESTORS_MAX}; at = parentOf(at)) ancestors.push({ tag: tagName(at), elementId: idOf(at) });
    send({ type: 'inspected', elementId: idOf(target), tag: tagName(target), text: readText(target).trim().slice(0, 2000), styles, attributes, ancestors });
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

  // --- Animations (SDD-156): CSS ones and SMIL, played, paused and started over as one ---
  const CssAnimation = window.CSSAnimation;
  const hasAnimations = typeof CssAnimation === 'function' && typeof Document.prototype.getAnimations === 'function';
  let motion = null;
  let playing = false;
  let elapsed = 0;
  let since = 0;
  let ticking;
  const seconds = (value) => {
    const found = /^\s*(\d+(?:\.\d+)?)(ms|s|min)?\s*$/.exec(value || '');
    return found ? Number(found[1]) * (found[2] === 'ms' ? 0.001 : found[2] === 'min' ? 60 : 1) : 0;
  };
  const scanMotion = () => {
    if (!hasAnimations) return null;
    const css = Array.from(bound(Document.prototype.getAnimations)(page)).filter((one) => one instanceof CssAnimation);
    const smil = findAll(page, 'animate, animateTransform, animateMotion, set');
    if (!css.length && !smil.length) return null;
    const timing = bound(AnimationEffect.prototype.getComputedTiming);
    const effectOf = get(Animation.prototype, 'effect');
    let length = 0;
    let loops = false;
    for (const one of css) {
      const { delay, duration, iterations } = timing(effectOf(one));
      if (iterations === Infinity) loops = true;
      length = max(length, (delay || 0) + (Number(duration) || 0) * (iterations === Infinity ? 1 : iterations));
    }
    for (let i = 0; i < smil.length; i += 1) {
      const at = smil[i];
      if (getAttribute(at, 'repeatCount') === 'indefinite' || getAttribute(at, 'repeatDur') === 'indefinite') loops = true;
      const times = max(1, Number(getAttribute(at, 'repeatCount')) || 1);
      length = max(length, (seconds(getAttribute(at, 'begin')) + seconds(getAttribute(at, 'dur')) * times) * 1000);
    }
    return { css, svgs: smil.length ? findAll(page, 'svg') : [], duration: min(3600000, max(1, length)), loops };
  };
  const position = () => {
    const at = elapsed + (playing ? clockNow() - since : 0);
    return motion.loops ? at % motion.duration : min(at, motion.duration);
  };
  const sayMotion = () => send({ type: 'animation', playing, time: round(position() / 10) / 100, duration: round(motion.duration / 10) / 100, reduced: reducedMotion });
  const each = (cssRun, svgRun) => {
    for (const one of motion.css) cssRun(one);
    for (let i = 0; i < motion.svgs.length; i += 1) svgRun(motion.svgs[i]);
  };
  const halt = () => {
    each(bound(Animation.prototype.pause), bound(SVGSVGElement.prototype.pauseAnimations));
    elapsed = position();
    playing = false;
    stopEvery(ticking);
  };
  const run = () => {
    each(bound(Animation.prototype.play), bound(SVGSVGElement.prototype.unpauseAnimations));
    since = clockNow();
    playing = true;
    stopEvery(ticking);
    ticking = every(() => {
      if (!motion.loops && position() >= motion.duration) halt();
      sayMotion();
    }, 250);
  };
  const rewind = () => {
    const seek = bound(Object.getOwnPropertyDescriptor(Animation.prototype, 'currentTime').set);
    const svgSeek = bound(SVGSVGElement.prototype.setCurrentTime);
    each((one) => seek(one, 0), (svg) => svgSeek(svg, 0));
    elapsed = 0;
    since = clockNow();
  };
  const animate = (action) => {
    if (!motion) return;
    if (action === 'pause') halt();
    else {
      if (action === 'restart' || (!motion.loops && position() >= motion.duration)) rewind();
      run();
    }
    sayMotion();
  };
  /** Found once the screen is laid out. With reduced motion it starts paused, until the person plays it. */
  const startMotion = () => {
    motion = scanMotion();
    if (!motion) return;
    rewind();
    if (reducedMotion) halt();
    else run();
    sayMotion();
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
    for (const type of ['resize', 'scroll', 'load', 'toggle', 'change', 'click', 'input']) listen(window, type, changed, true);
    changed();
  };

  const named = (id) => (typeof id === 'string' && ID.test(id) ? element(id) : null);
  let marked = [];
  const mark = (ids) => {
    for (const element of marked) removeAttribute(element, '${CHANGED}');
    marked = ids.map(named).filter(Boolean);
    for (const element of marked) setAttribute(element, '${CHANGED}', '');
  };

  // --- One slide of a deck (SDD-154 F5-20) ---
  let slideShown = null;
  let presenting = false;
  let stilled = false;
  /** What each hidden slide said about its own display, to give it back. */
  const hidden = new Map();
  const still = () => {
    const head = find(page, ':root > head');
    if (stilled || !head) return;
    stilled = true;
    const style = createElement(page, 'style');
    append(style, createText(page, '@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.001ms!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0.001ms!important;transition-delay:0s!important;scroll-behavior:auto!important}}'));
    append(head, style);
  };
  const showSlide = (slideId, full) => {
    const slides = findAll(page, ':root > body > section.slide');
    let wantedSlide = null;
    for (let i = 0; i < slides.length; i += 1) if (getAttribute(slides[i], 'id') === slideId) wantedSlide = slides[i];
    if (!wantedSlide) return;
    slideShown = wantedSlide;
    presenting = full === true;
    still();
    if (presenting) highlight(null);
    for (let i = 0; i < slides.length; i += 1) {
      const at = slides[i];
      const style = styleOf(at);
      if (at === wantedSlide) {
        const was = hidden.get(at);
        if (!was) continue;
        hidden.delete(at);
        if (was[0]) setValue(style, 'display', was[0], was[1]);
        else removeValue(style, 'display');
      } else {
        if (!hidden.has(at)) hidden.set(at, [getValue(style, 'display'), priorityOf(style, 'display')]);
        // Written on the element: nothing a stylesheet or an animation says is stronger.
        setValue(style, 'display', 'none', 'important');
      }
    }
    changed();
  };
  const SLIDE_KEYS = { ArrowRight: 'next', ArrowLeft: 'previous', PageDown: 'next', PageUp: 'previous', Home: 'first', End: 'last' };

  const command = (event) => {
    const message = data(event);
    if (message?.type === 'slide' && typeof message.slideId === 'string' && ID.test(message.slideId)) return showSlide(message.slideId, message.presenting);
    if (message?.type === 'highlight') return highlight(named(message.elementId));
    if (message?.type === 'animation' && ['play', 'pause', 'restart'].includes(message.action)) return animate(message.action);
    if (message?.type === 'select') {
      const target = named(message.elementId);
      return target ? pick(target) : undefined;
    }
    if (message?.type === 'locked' && Array.isArray(message.elementIds)) {
      lockedIds = new Set(message.elementIds.slice(0, ${DESIGN_BRIDGE_LOCKED_MAX}).filter((id) => typeof id === 'string'));
      if (editor && isLocked(editor.target)) finish(false);
      return selectionChanged();
    }
    if (message?.type === 'mark' && Array.isArray(message.elementIds)) return mark(message.elementIds.slice(0, ${DESIGN_BRIDGE_RECTS_MAX}));
    if (message?.type === 'revert') {
      if (message.elementId === null) return Array.from(before.keys()).forEach(revert);
      const target = named(message.elementId);
      return target ? revert(target) : undefined;
    }
    if (message?.type === 'preview') {
      const target = named(message.elementId);
      if (target && editor && editor.target === target) finish(true);
      if (target && !isLocked(target)) previewOf(target, message);
      return changed();
    }
    if (message?.type === 'inspect') {
      const target = named(message.elementId);
      return target ? inspect(target) : undefined;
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
  const SHORTCUTS = { b: 'bold', i: 'italic', u: 'underline' };
  listen(window, 'keydown', (event) => {
    if (!port) return;
    const key = keyOf(event);
    if (editor) {
      // While writing, the keys are the text's: Enter keeps it, Escape gives it back.
      if (key === 'Escape' || (key === 'Enter' && !keyShift(event))) {
        cancel(event);
        return finish(key === 'Enter');
      }
      if ((keyCtrl(event) || keyMeta(event)) && SHORTCUTS[String(key).toLowerCase()]) cancel(event);
      return;
    }
    if (key === 'Escape') return send({ type: 'escape' });
    if (slideShown && !typing(event) && !altKey(event) && !keyCtrl(event) && !keyMeta(event)) {
      // The space bar turns the page only while presenting: on the board it moves the view.
      const to = presenting && key === ' ' ? 'next' : Object.hasOwn(SLIDE_KEYS, key) ? SLIDE_KEYS[key] : undefined;
      if (to) {
        cancel(event);
        return send({ type: 'slide-key', to });
      }
    }
    const id = idOf(selected);
    const shortcut = key === 'F10' && altKey(event) ? 'toolbar' : (keyCtrl(event) || keyMeta(event)) && !altKey(event) ? SHORTCUTS[String(key).toLowerCase()] : undefined;
    if (id && shortcut) {
      cancel(event);
      return send({ type: 'shortcut', elementId: id, shortcut });
    }
    if (key !== ' ' || typing(event)) return;
    cancel(event);
    space(true);
  }, true);
  listen(window, 'keyup', (event) => {
    // A space typed inside a button would press it when the key goes up.
    if (editor && keyOf(event) === ' ') cancel(event);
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
    nextFrame(() => nextFrame(startMotion));
  };
  listen(window, 'message', init);

  const pick = (picked) => {
    highlight(picked);
    send({ type: 'select', elementId: idOf(picked), tag: tagName(picked), text: readText(picked).trim().slice(0, ${DESIGN_BRIDGE_TEXT_MAX}) });
  };
  const pickedBy = (target) => {
    const hit = closest(target, '[data-cn-id]');
    const picked = hit && blockOf(hit);
    return picked && idOf(picked) ? picked : null;
  };

  listen(window, 'click', (event) => {
    if (!(event.target instanceof Element)) return;
    // A click in what is being written only moves the cursor.
    if (editor && closest(event.target, '[contenteditable]') === editor.wrap) return cancel(event);
    const link = closest(event.target, 'a');
    const screen = link && getAttribute(link, 'data-cn-href');
    // A link goes nowhere by itself: a fragment may scroll, anything else is for the app to open.
    if (link && (screen || getAttribute(link, 'href') === '#')) event.preventDefault();
    // A presentation is only looked at.
    if (!port || presenting) return;
    if (screen) return send({ type: 'navigate', path: screen });
    const picked = pickedBy(event.target);
    if (!picked) return;
    // A label would click its control next, and that would be picked instead.
    if (closest(event.target, 'label') && !closest(event.target, 'input, select, textarea, button')) event.preventDefault();
    pick(picked);
  }, true);

  listen(window, 'dblclick', (event) => {
    if (!port || presenting || !(event.target instanceof Element)) return;
    const picked = pickedBy(event.target);
    if (picked && picked === selected) start(picked);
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

/**
 * What a refused request is answered with (WO-1128). The app cannot read the status of a frame of another
 * origin, so the page says it, on the channel the frame is handed, and asks to be loaded again later.
 */
export function busyPage({ nonce, appOrigin, retryAfter }: { nonce: string; appOrigin: string; retryAfter: number }): string {
  checkBridge(nonce, appOrigin);
  const seconds = Math.min(Math.max(Math.trunc(retryAfter), 1), DESIGN_BRIDGE_RETRY_AFTER_MAX);
  const app = JSON.stringify(appOrigin).replaceAll('<', '\\u003c');
  const script = `addEventListener('message',function init(e){var m=e.data,p=e.ports[0];if(e.source!==parent||e.origin!==${app}||!p||!m||m.type!=='cn-init')return;removeEventListener('message',init);p.postMessage({type:'busy',session:m.session,retryAfter:${seconds}})})`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Vista previa ocupada</title><script nonce="${nonce}">${script}</script></head><body>too many requests</body></html>`;
}

function checkBridge(nonce: string, appOrigin: string): void {
  if (!/^[A-Za-z0-9+/_-]{8,128}={0,2}$/.test(nonce)) throw new Error('the nonce must be base64');
  if (!isHttpOrigin(appOrigin)) throw new Error('the app origin must be an http(s) origin');
}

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
  checkBridge(nonce, appOrigin);
  return `${html.slice(0, at)}<script nonce="${nonce}">${source(appOrigin)}</script>${OUTLINE}${html.slice(at)}`;
}
