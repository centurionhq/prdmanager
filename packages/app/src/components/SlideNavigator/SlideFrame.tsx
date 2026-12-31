/** One slide of a deck in its isolated frame, drawn at 1280 × 720 and scaled to the room it has (SDD-154 F5-21). */
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { DesignFrame } from '../DesignPreview/DesignFrame';
import { isIsolatedPreviewUrl, type BridgeMessage } from '../DesignPreview/preview-protocol';
import styles from './SlideNavigator.module.css';
import { canvasMessages } from '../canvas.messages.js';

export const SLIDE_WIDTH = 1280;
export const SLIDE_HEIGHT = 720;

export interface SlideFrameProps {
  readonly src: string;
  readonly title: string;
  readonly slideId: string;
  /** Hands the frame the keys of a presentation. */
  readonly presenting?: boolean;
  /** Takes input and focus; a frame that is only looked at does not. */
  readonly active?: boolean;
  /** Fits the whole of the box it is in, height included; without it the width decides. */
  readonly fill?: boolean;
  readonly onMessage?: (message: BridgeMessage) => void;
}

export function SlideFrame({ src, title, slideId, presenting = false, active = false, fill = false, onMessage = () => {} }: SlideFrameProps): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.25);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width = 0, height = 0 } = entry?.contentRect ?? {};
      if (width > 0) setScale(Math.min(width / SLIDE_WIDTH, fill && height > 0 ? height / SLIDE_HEIGHT : Number.POSITIVE_INFINITY));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fill]);

  if (!isIsolatedPreviewUrl(src, window.location.origin)) {
    return <p role="alert">{canvasMessages().notIsolatedSlide}</p>;
  }
  return (
    <div ref={box} className={fill ? `${styles.slide} ${styles.fill}` : styles.slide}>
      <div className={styles.scaled} style={{ width: SLIDE_WIDTH * scale, height: SLIDE_HEIGHT * scale }}>
        <DesignFrame
          key={src}
          src={src}
          title={title}
          active={active}
          slide={{ id: slideId, presenting }}
          style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT, transform: `scale(${scale})`, transformOrigin: '0 0' }}
          onMessage={onMessage}
        />
      </div>
    </div>
  );
}
