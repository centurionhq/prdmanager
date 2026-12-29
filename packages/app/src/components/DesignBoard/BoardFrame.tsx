/**
 * One screen on the board (WO-1132, SDD-160, ADR-016 D2/D4): its name, and in its place a marker, a loading
 * state, a failure or the isolated frame. Over a frame that is not active there is a cover, so the wheel, the
 * drag and the pinch reach the app and a click picks the screen.
 */
import { useRef, type ReactElement } from 'react';
import { Button } from '../Button/Button';
import { DesignFrame, type BridgeLink } from '../DesignPreview/DesignFrame';
import { isIsolatedPreviewUrl, type BridgeMessage } from '../DesignPreview/preview-protocol';
import { Skeleton } from '../Skeleton/Skeleton';
import type { FrameBox } from './board-layout';
import styles from './DesignBoard.module.css';

export type FrameState =
  | { readonly kind: 'placeholder' | 'loading' | 'generating' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'live'; readonly src: string };

export interface BoardFrameProps {
  readonly box: FrameBox;
  readonly designTitle: string;
  readonly state: FrameState;
  readonly active: boolean;
  /** Set on a frame that is not active, and on every frame while the view is being dragged. */
  readonly covered: boolean;
  /** The element the bridge outlines; `null` for none. */
  readonly highlight: string | null;
  readonly measure?: readonly string[];
  readonly locked?: readonly string[];
  readonly link?: BridgeLink;
  readonly onActivate: () => void;
  readonly onFocus: () => void;
  readonly onRetry: () => void;
  /** `place` is the frame's box on the window: what turns a point of the screen into a point of the app. */
  readonly onMessage: (message: BridgeMessage, place: HTMLElement) => void;
}

export function BoardFrame({ box, designTitle, state, active, covered, highlight, measure, locked, link, onActivate, onFocus, onRetry, onMessage }: BoardFrameProps): ReactElement {
  const place = useRef<HTMLDivElement>(null);
  const generating = state.kind === 'generating';
  const name = generating ? 'Pantalla nueva' : box.path;
  const isolated = state.kind !== 'live' || isIsolatedPreviewUrl(state.src, window.location.origin);
  const problem = state.kind === 'error' ? state.message : isolated ? null : 'No se muestra esta pantalla: su dirección de vista previa no está aislada de Centurion.';

  function content(): ReactElement {
    if (problem !== null) {
      return (
        <div role="alert" className={styles.problem}>
          <p>{problem}</p>
          {state.kind === 'error' ? <Button onClick={onRetry}>Reintentar</Button> : null}
        </div>
      );
    }
    if (state.kind === 'live') {
      return (
        <DesignFrame
          key={state.src}
          src={state.src}
          title={`Vista previa aislada de «${designTitle}» · ${box.path}`}
          style={{ width: box.width, height: box.height }}
          active={active}
          highlight={highlight}
          measure={measure}
          locked={locked}
          link={link}
          onMessage={(message) => place.current && onMessage(message, place.current)}
        />
      );
    }
    if (generating) return <p className={styles.marker}>Generando…</p>;
    if (state.kind === 'loading') return <Skeleton rows={8} />;
    return <p className={styles.marker}>{box.path}</p>;
  }

  return (
    <div className={styles.screen} data-board-frame={box.key} style={{ left: box.x, top: box.y, width: box.width }}>
      <div className={styles.name}>{active ? `${name} · activa (Esc)` : name}</div>
      <div ref={place} className={[styles.box, active ? styles.active : null, generating ? styles.generating : null].filter(Boolean).join(' ')} style={{ width: box.width, height: box.height }}>
        {content()}
        {covered && !generating && problem === null ? (
          <button type="button" data-cover="" className={styles.cover} aria-label={`Elegir la pantalla ${box.path} de «${designTitle}»`} onClick={onActivate} onFocus={onFocus} />
        ) : null}
      </div>
    </div>
  );
}
