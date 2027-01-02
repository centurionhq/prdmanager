/**
 * The board (WO-1131, SDD-160, ADR-016): every screen of every design at once, on a surface that pans and
 * zooms with mouse, trackpad, touch and keyboard. It is the only place that knows the library underneath (D1).
 * The wheel is handled here, so the one over the board and the one the active screen forwards move it alike,
 * with a zoom step proportional to the scale.
 */
import { AnimationControls, type AnimationAction, type AnimationState } from '../DesignPreview/AnimationControls';
import 'react-zoom-pan-pinch/dist/styles.css';
import { DESIGN_BRIDGE_RECTS_MAX, type DesignBridgeRect } from '@prdm/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch';
import { useMediaQuery } from '../../lib/use-media-query';
import { Button } from '../Button/Button';
import type { BridgeLink } from '../DesignPreview/DesignFrame';
import { selectedElement, type BridgeMessage, type SelectedElement } from '../DesignPreview/preview-protocol';
import type { Bounds, Box } from '../ElementToolbar/place-toolbar';
import { EmptyState } from '../EmptyState/EmptyState';
import { SelectField } from '../SelectField/SelectField';
import { ToggleChips } from '../ToggleChips/ToggleChips';
import { BoardFrame, type BoardPin, type FrameState } from './BoardFrame';
import { boardLayout, clampScale, DEVICES, fitView, frameKey, HEIGHT_MAX, NAME_HEIGHT, ZOOM_MAX, ZOOM_MIN, type Device, type FrameBox, type Size, type View } from './board-layout';
import styles from './DesignBoard.module.css';
import { liveFrames } from './frame-policy';
import { canvasMessages } from '../canvas.messages.js';

export interface BoardScreen {
  readonly path: string;
  /** A slide of a deck has its own place on the board, served from the same file (SDD-154 F5-21). */
  readonly slide?: { readonly id: string; readonly number: number; readonly title: string };
  /** Signed address on the preview origin; `null` while there is none. */
  readonly src: string | null;
  readonly error: string | null;
  /** Changes with what the screen is served from: a height reported before no longer holds. */
  readonly stamp?: string;
  /** The agent is changing it, or just did. */
  readonly mark?: 'working' | 'done';
  readonly pins?: readonly BoardPin[];
  /** Elements of the screen a change of a shared style reached. */
  readonly changed?: readonly string[];
  /** Why there is nothing to show in this place, instead of a screen. */
  readonly missing?: string;
}

export interface BoardDesign {
  readonly id: string;
  readonly title: string;
  readonly screens: readonly BoardScreen[];
  /** A job is writing this design: the next screen has its place already. */
  readonly generating: boolean;
  /** What is said of the design beside its name. */
  readonly status?: BoardStatus;
}

export interface BoardStatus {
  readonly badges?: ReactNode;
  readonly caption: string;
}

export interface DesignBoardProps {
  readonly designs: readonly BoardDesign[];
  /** The one screen that takes input, as `frameKey`. */
  readonly active: string | null;
  /** `clicked` when the person clicked the screen, not when they moved to it. */
  readonly onActive: (key: string | null, clicked?: boolean) => void;
  /** The element chosen in the active screen. */
  readonly highlight: string | null;
  /** Takes the view to a screen; `at` tells one request from the next. */
  readonly goTo: { readonly key: string; readonly at: number } | null;
  /** The screens that hold a live frame, and so need an address. */
  readonly onLive: (keys: readonly string[]) => void;
  readonly onRetry: (key: string) => void;
  readonly onSelectElement: (designId: string, path: string, element: SelectedElement, slideId?: string) => void;
  readonly onNavigate: (designId: string, path: string) => void;
  /** With it, a slide can be dragged by its name to the place of another of its deck. */
  readonly onMoveSlide?: (designId: string, slideId: string, to: number) => void;
  /** What is said and done about the chosen screen: over the top of the surface, or under it at 375 px. */
  readonly overlay?: ReactNode;
  /** The controls on the other side of the devices (the modes). */
  readonly tools?: ReactNode;
  /** After the devices: what leaves a way of looking at the board. */
  readonly actions?: ReactNode;
  /** What is drawn over the chosen elements of the active screen (SDD-163). */
  readonly layer?: ElementLayer;
}

export interface LayerView {
  /** Where the asked elements are, in the pixels of the canvas. */
  readonly rects: ReadonlyMap<string, Box>;
  readonly bounds: Bounds;
  /** Canvas pixels per pixel of the screen. */
  readonly scale: number;
  /** Where the active screen is, in the pixels of the canvas. */
  readonly frame: Box;
  /** Moves the board as the wheel over it does, for what is drawn on top of a screen. */
  readonly wheel: (event: WheelEvent) => void;
}

export interface ElementLayer {
  readonly measure: readonly string[];
  readonly locked: readonly string[];
  readonly link: BridgeLink;
  /** What the active screen says about its elements. */
  readonly onMessage: (message: BridgeMessage) => void;
  readonly render: (view: LayerView) => ReactNode;
}

/** A name no file of a design can have. */
const GENERATING = '*';
const PAN_STEP = 80;
const ZOOM_STEP = 1.25;
/** Per px of wheel with Ctrl or Cmd held, and the travel one event may count: a notch zooms about 35 %. */
const WHEEL_ZOOM = 0.006;
const WHEEL_ZOOM_TRAVEL = 50;
const ANIMATION_MS = 160;
/** Room between the bar of controls and what is fitted above it. */
const CONTROLS_GAP = 8;
/** Heights one screen may report before the board stops following it: an animation would report forever. */
const HEIGHT_CHANGES_MAX = 20;

interface Reported {
  readonly stamp: string | undefined;
  readonly height: number;
  readonly changes: number;
}
const COMPACT_QUERY = '(max-width: 767px)';
const DEVICE_OPTIONS = (Object.keys(DEVICES) as Device[]).map((value) => ({ value, label: DEVICES[value].label }));
type SlideStep = Extract<BridgeMessage, { type: 'slide-key' }>['to'];
const SLIDE_STEPS: Readonly<Record<string, SlideStep>> = { ArrowRight: 'next', ArrowLeft: 'previous', PageDown: 'next', PageUp: 'previous', Home: 'first', End: 'last' };
const ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP] };
const PAN_BUTTONS = [['moveLeft', '←', 'ArrowLeft'], ['moveUp', '↑', 'ArrowUp'], ['moveDown', '↓', 'ArrowDown'], ['moveRight', '→', 'ArrowRight']] as const;

/** What a screen is called on the board: a slide shares its file with the rest of the deck. */
export const boardPath = ({ path, slide }: Pick<BoardScreen, 'path' | 'slide'>): string => (slide ? `${path}#${slide.id}` : path);

const sameKeys = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((key, i) => key === b[i]);
const isField = (target: EventTarget): boolean => target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName);

function RowHeading({ y, title, status }: { readonly y: number; readonly title: string; readonly status: BoardStatus | undefined }): ReactElement {
  return (
    <div className={styles.heading} style={{ top: y }}>
      <div className={styles.headingLine}>
        <h3 className={styles.title}>{title}</h3>
        {status?.badges ? <span className={styles.badges}>{status.badges}</span> : null}
      </div>
      {status ? <p className={styles.caption}>{status.caption}</p> : null}
    </div>
  );
}

/** The pane's size: `null` where it cannot be measured, and the last known one while it is hidden. */
function usePaneSize(element: HTMLElement | null): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width = 0, height = 0 } = entry?.contentRect ?? {};
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return size;
}

export function DesignBoard({ designs, active, onActive, highlight, goTo, onLive, onRetry, onSelectElement, onNavigate, onMoveSlide, overlay = null, tools = null, actions = null, layer }: DesignBoardProps): ReactElement {
  const [device, setDevice] = useState<Device>('desktop');
  const [heights, setHeights] = useState<Readonly<Record<string, Reported>>>({});
  const [pane, setPaneElement] = useState<HTMLDivElement | null>(null);
  const size = usePaneSize(pane);
  const [percent, setPercent] = useState(100);
  const [live, setLive] = useState<readonly string[]>([]);
  const [dragging, setDragging] = useState(false);
  /** A slide is being dragged: every frame is covered, or the one under the pointer would take the drop. */
  const [moving, setMoving] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [arrows, setArrows] = useState(false);
  const api = useRef<ReactZoomPanPinchContentRef>(null);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 });
  /** Until the person moves the view, it keeps showing everything. */
  const following = useRef(true);
  const released = useRef<string | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [floating, setFloating] = useState<HTMLDivElement | null>(null);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const duration = reducedMotion ? 0 : ANIMATION_MS;
  const compact = useMediaQuery(COMPACT_QUERY);
  /** The screen the view was last taken to, while nothing else has moved it since. */
  const shown = useRef<FrameBox | null>(null);
  /** Where the bridge last said the asked elements are, and in which frame. */
  const [reported, setReported] = useState<{ key: string; rects: readonly DesignBridgeRect[] } | null>(null);
  const [placed, setPlaced] = useState<LayerView | null>(null);
  /** The same for the pinned elements, of every screen that has pins. */
  const [pinned, setPinned] = useState<Readonly<Record<string, readonly DesignBridgeRect[]>>>({});
  /** Counts moves of the view: what is drawn over a screen is placed again after each one. */
  const [moves, setMoves] = useState(0);

  /** On a phone the line goes beside the title: a row of its own leaves the screens under the zoom buttons. */
  const narrow = useMediaQuery('(max-width: 767px)');
  const layout = boardLayout(
    designs.map(({ id, title, screens, generating, status }) => ({ id, title, captioned: status !== undefined && !narrow, screens: [...screens.map(boardPath), ...(generating ? [GENERATING] : [])], slides: screens.some((screen) => screen.slide) })),
    device,
    Object.fromEntries(
      designs.flatMap(({ id, screens }) =>
        screens.flatMap((screen) => {
          const key = frameKey(id, boardPath(screen));
          const reported = heights[key];
          // Kept while a new version loads behind it, so the board does not jump; its swap forgets it.
          return reported ? [[key, reported.height] as const] : [];
        }),
      ),
    ),
  );

  const latest = useRef({ layout, size, active, live, layered: false });
  latest.current = { layout, size, active, live, layered: layer !== undefined };

  /** Which frames live follows the view. Without a measure of the pane, everything counts as in view. */
  const refresh = useCallback(() => {
    const now = latest.current;
    const frames = now.layout.frames.filter((frame) => frame.path !== GENERATING);
    const next = liveFrames({
      frames,
      view: now.size ? view.current : { scale: 1, x: 0, y: 0 },
      pane: now.size ?? { width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER },
      margin: now.size ? undefined : 0,
      active: now.active,
      previous: now.live,
    });
    if (!sameKeys(next, now.live)) {
      now.live = next;
      setLive(next);
    }
  }, []);

  const apply = useCallback(
    (next: View, animationMs = 0) => {
      view.current = next;
      void api.current?.setTransform(next.x, next.y, next.scale, animationMs);
      setPercent(Math.round(next.scale * 100));
      setMoves((n) => n + 1);
      refresh();
    },
    [refresh],
  );

  /** The person is moving the view: it no longer follows the whole board, nor a screen it was taken to. */
  const letGo = (): void => {
    following.current = false;
    shown.current = null;
  };

  const panBy = (dx: number, dy: number): void => {
    letGo();
    const { scale, x, y } = view.current;
    apply({ scale, x: x + dx, y: y + dy });
  };

  /** Zooms keeping the point of the pane at (`px`, `py`) where it is. */
  const zoomAt = (scale: number, px: number, py: number, animationMs = 0): void => {
    letGo();
    const now = view.current;
    const next = clampScale(scale);
    apply({ scale: next, x: px - ((px - now.x) * next) / now.scale, y: py - ((py - now.y) * next) / now.scale }, animationMs);
  };

  const zoomCentred = (scale: number): void => zoomAt(scale, (size?.width ?? 0) / 2, (size?.height ?? 0) / 2, duration);

  /** What floats over the pane, at its top and at its bottom: what is fitted between them is not hidden. */
  const covered = (): number => (floating?.offsetHeight ? floating.offsetHeight + CONTROLS_GAP : 0);
  const fitted = (bounds: Parameters<typeof fitView>[0], pane: Size): View => {
    const top = covered();
    const view = fitView(bounds, { width: pane.width, height: pane.height - top - (controls.current?.offsetHeight ?? 0) - CONTROLS_GAP });
    return { ...view, y: view.y + top };
  };

  const fit = (animationMs: number): void => {
    following.current = true;
    shown.current = null;
    if (size) apply(fitted(layout, size), animationMs);
  };

  const whole = (box: FrameBox) => ({ x: box.x, y: box.y - NAME_HEIGHT, width: box.width, height: box.height + NAME_HEIGHT });

  const show = (box: FrameBox): void => {
    following.current = false;
    shown.current = box;
    if (size) apply(fitted(whole(box), size), duration);
  };

  const wheel = (dx: number, dy: number, zoom: boolean, clientX: number, clientY: number): void => {
    if (!zoom) return panBy(-dx, -dy);
    const rect = pane?.getBoundingClientRect();
    const travel = Math.max(-WHEEL_ZOOM_TRAVEL, Math.min(WHEEL_ZOOM_TRAVEL, dy));
    zoomAt(view.current.scale * Math.exp(-travel * WHEEL_ZOOM), clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0));
  };
  const wheelRef = useRef(wheel);
  wheelRef.current = wheel;

  const wheeled = useCallback((event: WheelEvent): void => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : 1;
    const sideways = event.shiftKey && event.deltaX === 0;
    wheelRef.current((sideways ? event.deltaY : event.deltaX) * unit, (sideways ? 0 : event.deltaY) * unit, event.ctrlKey || event.metaKey, event.clientX, event.clientY);
  }, []);

  // Not React's `onWheel`: that one is passive, and the browser would scroll and zoom the page.
  useEffect(() => {
    if (!pane) return undefined;
    const listener = wheeled;
    pane.addEventListener('wheel', listener, { passive: false });
    return () => pane.removeEventListener('wheel', listener);
  }, [pane]);

  useLayoutEffect(() => {
    if (size && following.current) apply(fitted(layout, size));
    else refresh();
  }, [size?.width, size?.height, layout.width, layout.height, layout.frames.length, active, floating, apply, refresh]);

  // A screen the view was taken to stays in it when what is around the pane takes or gives room.
  useLayoutEffect(() => {
    if (size && !following.current && shown.current) apply(fitted(whole(shown.current), size));
  }, [size?.width, size?.height, floating]);

  useEffect(() => onLive(live), [live, onLive]);

  // After the view moved on screen: the frame's box says where each reported element ended up.
  useLayoutEffect(() => {
    const frame = layer && reported && reported.key === active ? pane?.querySelector(`[data-board-frame="${CSS.escape(reported.key)}"] iframe`) : null;
    if (!layer || !pane) return setPlaced(null);
    // A screen being loaded anew keeps what was drawn over it where it was.
    if (!frame) return reported?.key === active ? undefined : setPlaced(null);
    const stage = pane.getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    const scale = view.current.scale;
    setPlaced({
      rects: new Map(reported!.rects.map((rect) => [rect.elementId, { x: box.left - stage.left + rect.x * scale, y: box.top - stage.top + rect.y * scale, width: rect.width * scale, height: rect.height * scale }])),
      bounds: { top: covered(), width: stage.width, height: stage.height - (controls.current?.offsetHeight ?? 0) - CONTROLS_GAP },
      scale,
      frame: { x: box.left - stage.left, y: box.top - stage.top, width: box.width, height: box.height },
      wheel: wheeled,
    });
  }, [layer !== undefined, reported, active, moves, size?.width, size?.height, layout.width, layout.height, floating]);

  useEffect(() => {
    const box = goTo ? latest.current.layout.frames.find((frame) => frame.key === goTo.key) : undefined;
    if (box) show(box);
    // Only a new request moves the view, or the first time the pane can be measured.
  }, [goTo, size === null]);

  useEffect(() => {
    const release = (): void => setSpaceHeld(false);
    window.addEventListener('blur', release);
    return () => window.removeEventListener('blur', release);
  }, []);

  const coverOf = (key: string): HTMLElement | null => pane?.querySelector<HTMLElement>(`[data-board-frame="${CSS.escape(key)}"] [data-cover]`) ?? null;

  useEffect(() => {
    if (active !== null || released.current === null) return;
    coverOf(released.current)?.focus({ preventScroll: true });
    released.current = null;
  }, [active]);

  function release(): void {
    released.current = active;
    setSpaceHeld(false);
    onActive(null);
  }

  function activate(key: string, clicked?: boolean): void {
    shown.current = null;
    onActive(key, clicked);
    // The cover goes away with its focus: the board keeps the keyboard, so Escape releases.
    pane?.focus({ preventScroll: true });
  }

  /** A screen reached with Tab that is out of view is brought in. */
  function reveal(box: FrameBox, cover: Element | null): void {
    if (!size || !cover?.matches(':focus-visible')) return;
    const { scale, x, y } = view.current;
    const area = whole(box);
    const left = x + area.x * scale;
    const top = y + area.y * scale;
    if (left >= 0 && top >= 0 && left + area.width * scale <= size.width && top + area.height * scale <= size.height) return;
    following.current = false;
    apply({ scale, x: size.width / 2 - (area.x + area.width / 2) * scale, y: size.height / 2 - (area.y + area.height / 2) * scale }, duration);
  }

  const screenOf = (box: FrameBox): BoardScreen | undefined => designs.find((design) => design.id === box.designId)?.screens.find((screen) => boardPath(screen) === box.path);

  const isSlide = (key: string | null): boolean => layout.frames.some((frame) => frame.key === key && screenOf(frame)?.slide !== undefined);

  /** The arrows of a deck: to the slide beside the chosen one, within its design. */
  function turn(to: SlideStep): void {
    const slides = latest.current.layout.frames.filter((frame) => screenOf(frame)?.slide);
    const now = slides.find((frame) => frame.key === latest.current.active);
    if (!now) return;
    const deck = slides.filter((frame) => frame.designId === now.designId);
    const at = deck.indexOf(now);
    const next = deck[to === 'first' ? 0 : to === 'last' ? deck.length - 1 : Math.min(deck.length - 1, Math.max(0, at + (to === 'next' ? 1 : -1)))]!;
    if (next === now) return;
    activate(next.key);
    show(next);
  }

  /** What a screen is asked the place of: what the layer draws over, on the active one, and its pins. */
  function measured(box: FrameBox): readonly string[] | undefined {
    const pins = screenOf(box)?.pins?.flatMap((pin) => pin.elementId ?? []) ?? [];
    const layered = box.key === active ? layer?.measure : undefined;
    if (pins.length === 0) return layered;
    return [...new Set([...(layered ?? []), ...pins])].slice(0, DESIGN_BRIDGE_RECTS_MAX);
  }

  /** What each screen with animations last said of them, and what was last asked of the active one. */
  const [motions, setMotions] = useState<Readonly<Record<string, AnimationState>>>({});
  const [animate, setAnimate] = useState<{ action: AnimationAction; at: number }>();
  const motion = active === null ? undefined : motions[active];

  function receive(box: FrameBox, message: BridgeMessage, place: HTMLElement): void {
    // A screen is untrusted: a format it asks for is only heard while the person's keyboard is in it.
    if (message.type === 'shortcut' && message.shortcut !== 'toolbar' && document.activeElement !== place.querySelector('iframe')) return;
    if (message.type === 'animation') {
      const { playing, time, duration, reduced } = message;
      setMotions((all) => ({ ...all, [box.key]: { playing, time, duration, reduced } }));
    } else if (message.type === 'height') {
      // A slide keeps its 16:9.
      if (screenOf(box)?.slide) return;
      const stamp = screenOf(box)?.stamp;
      const height = Math.min(message.height, HEIGHT_MAX);
      setHeights((all) => {
        const last = all[box.key]?.stamp === stamp ? all[box.key] : undefined;
        if (last && (last.height === height || last.changes >= HEIGHT_CHANGES_MAX)) return all;
        return { ...all, [box.key]: { stamp, height, changes: (last?.changes ?? 0) + 1 } };
      });
    } else if (message.type === 'select') {
      onActive(box.key);
      const screen = screenOf(box);
      const picked = selectedElement(message);
      if (screen?.slide) onSelectElement(box.designId, screen.path, picked, screen.slide.id);
      else onSelectElement(box.designId, box.path, picked);
    } else if (message.type === 'editing' || message.type === 'edited') {
      // What was written arrives after the person has moved on, when moving on is what ended it.
      layer?.onMessage(message);
    } else if (message.type === 'rects') {
      // Kept for every screen: a pin on an element already asked about brings no new measure.
      setPinned((all) => ({ ...all, [box.key]: message.rects }));
      if (box.key === active) setReported({ key: box.key, rects: message.rects });
    } else if (box.key === active && (message.type === 'ready' || message.type === 'inspected' || message.type === 'range' || message.type === 'shortcut')) {
      layer?.onMessage(message);
    } else if (message.type === 'navigate') {
      const design = designs.find((candidate) => candidate.id === box.designId);
      if (design?.screens.some((screen) => screen.path === message.path)) onNavigate(box.designId, message.path);
    } else if (box.key === active && message.type === 'wheel') {
      const rect = place.getBoundingClientRect();
      const scale = view.current.scale;
      const sideways = message.shift && message.dx === 0;
      wheel(sideways ? message.dy : message.dx, sideways ? 0 : message.dy, message.ctrl || message.meta, rect.left + message.x * scale, rect.top + message.y * scale);
    } else if (box.key === active && message.type === 'space') {
      setSpaceHeld(message.down);
    } else if (box.key === active && message.type === 'escape') {
      release();
    } else if (box.key === active && message.type === 'slide-key') {
      turn(message.to);
    }
  }

  function keyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && active !== null) return release();
    if (isField(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
    // With a slide in hand, the sideways arrows go through the deck.
    const to = isSlide(active) ? SLIDE_STEPS[event.key] : undefined;
    if (to) {
      event.preventDefault();
      return turn(to);
    }
    const arrow = ARROWS[event.key];
    if (arrow) panBy(...arrow);
    else if (event.key === '+' || event.key === '=') zoomCentred(view.current.scale * ZOOM_STEP);
    else if (event.key === '-') zoomCentred(view.current.scale / ZOOM_STEP);
    else if (event.key === '0') fit(duration);
    else if (event.key === '1') zoomCentred(1);
    else if (event.key === ' ') setSpaceHeld(true);
    else return;
    event.preventDefault();
  }

  function keyUp(event: KeyboardEvent): void {
    if (event.key !== ' ' || isField(event.target)) return;
    // Held to move the board, not to press the cover it started on.
    event.preventDefault();
    setSpaceHeld(false);
  }

  function stateOf(box: FrameBox): FrameState {
    if (box.path === GENERATING) return { kind: 'generating' };
    const screen = screenOf(box)!;
    if (screen.missing !== undefined) return { kind: 'missing', message: screen.missing };
    if (screen.error !== null) return { kind: 'error', message: screen.error };
    if (!live.includes(box.key)) return { kind: 'placeholder' };
    return screen.src === null ? { kind: 'loading' } : { kind: 'live', src: screen.src };
  }

  if (layout.rows.length === 0) return <EmptyState title={canvasMessages().noScreens} body={canvasMessages().noScreensBody} />;

  const screens = layout.frames.filter((frame) => frame.path !== GENERATING);
  const titleOf = (designId: string): string => designs.find((design) => design.id === designId)?.title ?? '';
  const nameOf = (box: FrameBox): string => {
    const slide = screenOf(box)?.slide;
    return slide ? `${slide.number} · ${slide.title}` : box.path;
  };
  const jump = (key: string): void => {
    const box = screens.find((frame) => frame.key === key);
    if (!box) return;
    activate(key);
    show(box);
  };

  return (
    <div className={styles.board}>
      <div className={styles.topBar}>
        {tools ? <div className={styles.tools}>{tools}</div> : null}
        <ToggleChips
          label={canvasMessages().device}
          options={DEVICE_OPTIONS}
          value={device}
          onChange={(value) => {
            if (!value) return;
            setDevice(value);
            setHeights({});
          }}
        />
        {actions}
      </div>
      <div className={styles.stage}>
        <div
          ref={setPaneElement}
          className={styles.pane}
          tabIndex={0}
          role="application"
          aria-label={canvasMessages().canvasHelp}
          onKeyDown={keyDown}
          onKeyUp={keyUp}
          // Focusing something out of view makes the browser scroll the clipped boxes under the board.
          onScrollCapture={(event) => {
            const scrolled = event.target as HTMLElement;
            scrolled.scrollLeft = 0;
            scrolled.scrollTop = 0;
          }}
        >
          <TransformWrapper
            ref={api}
            minScale={ZOOM_MIN}
            maxScale={ZOOM_MAX}
            limitToBounds={false}
            wheel={{ disabled: true }}
            doubleClick={{ disabled: true }}
            panning={{ velocityDisabled: true, excluded: [styles.handle ?? ''] }}
            autoAlignment={{ disabled: true }}
            onPanningStart={() => {
              shown.current = null;
              setDragging(true);
            }}
            onPanningStop={() => setDragging(false)}
            onPinchStart={() => {
              shown.current = null;
              setDragging(true);
            }}
            onPinchStop={() => setDragging(false)}
            onTransform={(_ref, state) => {
              const moved = { scale: state.scale, x: state.positionX, y: state.positionY };
              if (dragging) following.current = false;
              view.current = moved;
              setPercent(Math.round(moved.scale * 100));
              if (latest.current.layered) setMoves((n) => n + 1);
              refresh();
            }}
          >
            <TransformComponent disableStyleInjection wrapperClass={styles.wrapper!}>
              <div data-board-world="" className={styles.world} style={{ width: layout.width, height: layout.height }}>
                {layout.rows.map((row) => (
                  <RowHeading key={row.designId} y={row.y} title={row.title} status={designs.find((design) => design.id === row.designId)?.status} />
                ))}
                {layout.frames.map((box) => (
                  <BoardFrame
                    key={box.key}
                    box={box}
                    slide={screenOf(box)?.slide}
                    onDropSlide={onMoveSlide && ((slideId) => onMoveSlide(box.designId, slideId, screenOf(box)!.slide!.number))}
                    onSlideDrag={onMoveSlide && setMoving}
                    designTitle={titleOf(box.designId)}
                    state={stateOf(box)}
                    mark={screenOf(box)?.mark}
                    changed={screenOf(box)?.changed}
                    active={box.key === active}
                    covered={box.key !== active || dragging || moving || spaceHeld}
                    highlight={box.key === active ? highlight : null}
                    measure={measured(box)}
                    pins={screenOf(box)?.pins}
                    pinRects={pinned[box.key]}
                    scale={percent / 100}
                    locked={box.key === active ? layer?.locked : undefined}
                    link={box.key === active ? layer?.link : undefined}
                    animate={box.key === active ? animate : undefined}
                    onActivate={() => activate(box.key, true)}
                    onFocus={() => reveal(box, coverOf(box.key))}
                    onRetry={() => onRetry(box.key)}
                    onMessage={(message, place) => receive(box, message, place)}
                    freshHeight={DEVICES[device].height}
                    onSwap={() => setHeights(({ [box.key]: _replaced, ...rest }) => rest)}
                  />
                ))}
              </div>
            </TransformComponent>
          </TransformWrapper>
        </div>
        {layer && placed && !dragging ? layer.render(placed) : null}
        {overlay && !compact ? (
          <div ref={setFloating} className={styles.overlay}>
            {overlay}
          </div>
        ) : null}
        <div ref={controls} role="group" aria-label={canvasMessages().zoomAndPan} className={styles.controls}>
          <Button size="sm" aria-label={canvasMessages().zoomOut} onClick={() => zoomCentred(view.current.scale / ZOOM_STEP)}>
            −
          </Button>
          <output aria-label={canvasMessages().zoom} className={styles.percent}>
            {canvasMessages().percent(percent)}
          </output>
          <Button size="sm" aria-label={canvasMessages().zoomIn} onClick={() => zoomCentred(view.current.scale * ZOOM_STEP)}>
            +
          </Button>
          <Button size="sm" aria-label={canvasMessages().fitAllKey} onClick={() => fit(duration)}>
            {canvasMessages().fitAll}
          </Button>
          <Button size="sm" aria-label={canvasMessages().actualSize} onClick={() => zoomCentred(1)}>
            {canvasMessages().percent(100)}
          </Button>
          <SelectField
            label={canvasMessages().goToScreen}
            hideLabel
            value=""
            options={[{ value: '', label: canvasMessages().goToScreenCount(screens.length) }, ...screens.map((box) => ({ value: box.key, label: `${titleOf(box.designId)} · ${nameOf(box)}` }))]}
            onChange={jump}
          />
          <Button size="sm" className={styles.arrowsToggle} aria-label={canvasMessages().moveButtons} aria-expanded={arrows} onClick={() => setArrows(!arrows)}>
            ✥
          </Button>
          {arrows
            ? PAN_BUTTONS.map(([label, symbol, key]) => (
                <Button key={key} size="sm" className={styles.arrow} aria-label={canvasMessages()[label]} onClick={() => panBy(...ARROWS[key]!)}>
                  {symbol}
                </Button>
              ))
            : null}
        </div>
      </div>
      {motion ? <AnimationControls {...motion} onAction={(action) => setAnimate((last) => ({ action, at: (last?.at ?? 0) + 1 }))} /> : null}
      {overlay && compact ? <div className={styles.sheet}>{overlay}</div> : null}
    </div>
  );
}
