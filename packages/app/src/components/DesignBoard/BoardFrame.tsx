/**
 * One screen on the board (WO-1132, SDD-160, ADR-016 D2/D4): its name, and in its place a marker, a loading
 * state, a failure or the isolated frame. Over a frame that is not active there is a cover, so the wheel, the
 * drag and the pinch reach the app and a click picks the screen.
 */
import type { DesignBridgeRect } from '@prdm/contracts';
import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Button } from '../Button/Button';
import { DesignFrame, type BridgeLink, type DesignFrameProps } from '../DesignPreview/DesignFrame';
import { isIsolatedPreviewUrl, type BridgeMessage } from '../DesignPreview/preview-protocol';
import { Skeleton } from '../Skeleton/Skeleton';
import type { FrameBox } from './board-layout';
import styles from './DesignBoard.module.css';

export type FrameState =
  | { readonly kind: 'placeholder' | 'loading' | 'generating' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'missing'; readonly message: string }
  | { readonly kind: 'live'; readonly src: string };

/** A comment's place on a screen: beside its element, or at a fraction of the element or of the screen. */
export interface BoardPin {
  readonly number: number;
  readonly elementId?: string;
  readonly x?: number;
  readonly y?: number;
}

export interface BoardFrameProps {
  /** Said to the screen's animations, when it is the one in use. */
  readonly animate?: DesignFrameProps['animate'];
  readonly pins?: readonly BoardPin[];
  /** Where the bridge says the pinned elements are, in the screen's own pixels. */
  readonly pinRects?: readonly DesignBridgeRect[];
  /** The board's zoom, which pins do not shrink with. */
  readonly scale?: number;
  readonly box: FrameBox;
  /** The slide of a deck this frame shows, and what it is called. */
  readonly slide?: { readonly id: string; readonly number: number; readonly title: string };
  readonly designTitle: string;
  readonly state: FrameState;
  readonly mark?: 'working' | 'done';
  readonly active: boolean;
  /** Set on a frame that is not active, and on every frame while the view is being dragged. */
  readonly covered: boolean;
  /** The element the bridge outlines; `null` for none. */
  readonly highlight: string | null;
  readonly measure?: readonly string[];
  readonly locked?: readonly string[];
  readonly changed?: readonly string[];
  readonly link?: BridgeLink;
  /** A slide dragged by its name onto this one takes its place (SDD-154 F5-23). */
  readonly onDropSlide?: (slideId: string) => void;
  readonly onSlideDrag?: (on: boolean) => void;
  readonly onActivate: () => void;
  readonly onFocus: () => void;
  readonly onRetry: () => void;
  /** `place` is the frame's box on the window: what turns a point of the screen into a point of the app. */
  readonly onMessage: (message: BridgeMessage, place: HTMLElement) => void;
  /** How tall a screen starts: a new version loads at it, so that it can report being shorter. */
  readonly freshHeight?: number;
  /** A new version of the screen took the place of the one that was shown. */
  readonly onSwap?: () => void;
}

/** How long a new version has to say it is ready before it is shown anyway. */
export const SWAP_TIMEOUT_MS = 8000;
const SWAP_AFTER_WRITING_MS = 200;

/**
 * Which address is on screen and which one is loading behind it (SDD-161 D5). What the new one says is kept
 * until it is the one shown, and then heard in order.
 */
function useSwap(src: string | null, place: RefObject<HTMLDivElement | null>, deliver: (message: BridgeMessage) => void, onSwap: (() => void) | undefined) {
  const [held, setHeld] = useState(src);
  const shown = src === null ? null : (held ?? src);
  const pending = src !== null && src !== shown ? src : null;
  if (held !== shown) setHeld(shown);
  const kept = useRef<{ readonly src: string; readonly messages: BridgeMessage[] } | null>(null);
  const swapped = useRef(false);
  const hadFocus = useRef(false);
  /** The shown screen is being written over: the new one waits, or what was typed would be gone. */
  const busy = useRef(false);
  const waiting = useRef(false);

  function swap(): void {
    if (pending === null) return;
    if (busy.current) {
      waiting.current = true;
      return;
    }
    waiting.current = false;
    swapped.current = true;
    hadFocus.current = place.current?.querySelector('iframe') === document.activeElement;
    setHeld(pending);
  }

  function hear(message: BridgeMessage): void {
    if (pending === null || (message.type !== 'ready' && message.type !== 'height')) return;
    if (kept.current?.src !== pending) kept.current = { src: pending, messages: [] };
    kept.current.messages.push(message);
    if (message.type === 'ready') swap();
  }

  /** Said by the shown frame. */
  const latestSwap = useRef(swap);
  latestSwap.current = swap;
  function writingOver(on: boolean): void {
    busy.current = on;
    // What was written arrives right after the writing ends, from the frame that is about to go.
    if (!on && waiting.current) setTimeout(() => latestSwap.current(), SWAP_AFTER_WRITING_MS);
  }

  useEffect(() => {
    if (pending === null) return undefined;
    const timer = setTimeout(swap, SWAP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  // After the frames' own effects, so the one now shown already takes what is said to it.
  useEffect(() => {
    if (!swapped.current) return;
    swapped.current = false;
    onSwap?.();
    if (hadFocus.current) place.current?.querySelector('iframe')?.focus({ preventScroll: true });
    if (kept.current?.src === held) for (const message of kept.current.messages) deliver(message);
    kept.current = null;
  }, [held]);

  return { shown, pending, hear, writingOver };
}

export function BoardFrame({ box, designTitle, state, active, covered, highlight, measure, locked, link, onActivate, onFocus, onRetry, onMessage, freshHeight = box.height, onSwap, mark, changed, pins = [], pinRects = [], scale = 1, slide, onDropSlide, onSlideDrag, animate }: BoardFrameProps): ReactElement {
  // One kind of drag per design: a slide is not dropped on another deck.
  const carried = `application/x-cn-slide-${box.designId.toLowerCase()}`;
  const draggable = slide !== undefined && onDropSlide !== undefined;
  const place = useRef<HTMLDivElement>(null);
  /** The address that was refused until its frame stopped trying. */
  const [busy, setBusy] = useState<string | null>(null);
  const refused = state.kind === 'live' && state.src === busy;
  const generating = state.kind === 'generating';
  const name = generating ? 'Pantalla nueva' : slide ? `${slide.number} · ${slide.title}` : box.path;
  const shownSlide = slide && { id: slide.id, presenting: false };
  const isolated = state.kind !== 'live' || isIsolatedPreviewUrl(state.src, window.location.origin);
  const problem =
    state.kind === 'error'
      ? state.message
      : !isolated
        ? 'No se muestra esta pantalla: su dirección de vista previa no está aislada de Centurion.'
        : refused
          ? 'La vista previa está ocupada. Probá de nuevo en un momento.'
          : null;
  const deliver = (message: BridgeMessage): void => {
    if (place.current) onMessage(message, place.current);
  };
  const { shown, pending, hear, writingOver } = useSwap(problem === null && state.kind === 'live' ? state.src : null, place, deliver, onSwap);

  function content(): ReactNode {
    if (problem !== null) {
      return (
        <div role="alert" className={styles.problem}>
          <p>{problem}</p>
          {state.kind === 'error' || refused ? (
            <Button
              onClick={() => {
                setBusy(null);
                onRetry();
              }}
            >
              Reintentar
            </Button>
          ) : null}
        </div>
      );
    }
    if (shown !== null) {
      // Keyed by address and only ever added at the end or removed: moving a frame in the document reloads it.
      return [shown, ...(pending === null ? [] : [pending])].map((src) =>
        src === shown ? (
          <DesignFrame
            key={src}
            src={src}
            title={`Vista previa aislada de «${designTitle}» · ${name}`}
            slide={shownSlide}
            style={{ width: box.width, height: box.height }}
            active={active}
            highlight={highlight}
            measure={measure}
            locked={locked}
            link={link}
            animate={animate}
            changed={changed}
            onMessage={(message) => {
              if (message.type === 'busy') return setBusy(src);
              if (message.type === 'editing') writingOver(message.on);
              deliver(message);
            }}
          />
        ) : (
          <DesignFrame
            key={src}
            src={src}
            title={`Cargando la versión nueva de «${designTitle}» (${name})`}
            slide={shownSlide}
            style={{ width: box.width, height: freshHeight, visibility: 'hidden', position: 'absolute', top: 0, left: 0 }}
            active={false}
            onMessage={hear}
          />
        ),
      );
    }
    if (generating) return <p className={styles.marker}>Generando…</p>;
    if (state.kind === 'missing') return <p className={styles.marker}>{state.message}</p>;
    if (state.kind === 'loading') return <Skeleton rows={8} />;
    return <p className={styles.marker}>{name}</p>;
  }

  /** `null` while the screen has not said where the element is: a lost one is never said. */
  function placeOf({ elementId, x, y }: BoardPin): { left: string; top: string } | null {
    if (elementId === undefined) return { left: `${(x ?? 0) * 100}%`, top: `${(y ?? 0) * 100}%` };
    const rect = pinRects.find((candidate) => candidate.elementId === elementId);
    if (!rect) return null;
    return { left: `${rect.x + rect.width * (x ?? 1)}px`, top: `${rect.y + rect.height * (y ?? 0)}px` };
  }

  return (
    <div
      className={styles.screen}
      data-board-frame={box.key}
      style={{ left: box.x, top: box.y, width: box.width }}
      onDragOver={(event) => {
        if (draggable && event.dataTransfer.types.includes(carried)) event.preventDefault();
      }}
      onDrop={(event) => {
        const from = draggable ? event.dataTransfer.getData(carried) : '';
        if (!from) return;
        event.preventDefault();
        onSlideDrag?.(false);
        if (from !== slide!.id) onDropSlide!(from);
      }}
    >
      <div
        className={draggable ? `${styles.name} ${styles.handle}` : styles.name}
        draggable={draggable || undefined}
        onDragStart={(event) => {
          if (!draggable) return;
          event.dataTransfer.setData(carried, slide.id);
          onSlideDrag?.(true);
        }}
        onDragEnd={() => onSlideDrag?.(false)}
      >
        {active ? `${name} · activa (Esc)` : name}
        {mark ? <span className={styles[mark]}>{mark === 'working' ? ' · cambiando…' : ' · cambiado'}</span> : null}
      </div>
      <div ref={place} className={[styles.box, active ? styles.active : null, generating ? styles.generating : null, mark ? styles[`${mark}Box`] : null].filter(Boolean).join(' ')} style={{ width: box.width, height: box.height }}>
        {content()}
        {covered && !generating && problem === null ? (
          <button type="button" data-cover="" className={styles.cover} aria-label={slide ? `Elegir la diapositiva ${name} de «${designTitle}»` : `Elegir la pantalla ${box.path} de «${designTitle}»`} onClick={onActivate} onFocus={onFocus} />
        ) : null}
      </div>
      {pins.map((pin) => {
        const at = placeOf(pin);
        return at ? (
          <span key={pin.number} role="img" aria-label={`Comentario ${pin.number}`} className={styles.pin} style={{ ...at, transform: `translate(-50%, -50%) scale(${1 / scale})` }}>
            {pin.number}
          </span>
        ) : null;
      })}
    </div>
  );
}
