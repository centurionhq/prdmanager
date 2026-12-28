/**
 * The design viewer (WO-941, SDD-141; canvas `Construir-Diseno.dc.html`): desktop, tablet or 375 px, zoom,
 * preview or source, and the screen. The design is rendered at the device's real width, so its own breakpoints
 * apply, and then scaled to fit the pane.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from '../Button/Button';
import { SelectField } from '../SelectField/SelectField';
import { Skeleton } from '../Skeleton/Skeleton';
import { ToggleChips } from '../ToggleChips/ToggleChips';
import { DesignFrame } from './DesignFrame';
import { isIsolatedPreviewUrl, selectedElement, type BridgeMessage, type SelectedElement } from './preview-protocol';
import styles from './DesignPreview.module.css';

export type { SelectedElement };

type Device = 'desktop' | 'tablet' | 'mobile';
type Mode = 'preview' | 'code';

const DEVICES: Record<Device, { readonly label: string; readonly width: number; readonly height: number }> = {
  desktop: { label: 'Escritorio', width: 1280, height: 800 },
  tablet: { label: 'Tablet', width: 768, height: 1024 },
  mobile: { label: '375 px', width: 375, height: 812 },
};
const DEVICE_OPTIONS = (Object.keys(DEVICES) as Device[]).map((value) => ({ value, label: DEVICES[value].label }));
const MODE_OPTIONS: readonly { value: Mode; label: string }[] = [
  { value: 'preview', label: 'Vista previa' },
  { value: 'code', label: 'Código' },
];

const ZOOM = { min: 50, max: 150, step: 25 } as const;

export interface DesignPreviewProps {
  readonly title: string;
  /** The design's HTML files. */
  readonly screens: readonly string[];
  readonly screen: string;
  readonly onScreen: (path: string) => void;
  /** Signed address on the preview origin; `null` while there is none. */
  readonly src: string | null;
  /** The screen's source; `null` while it loads. */
  readonly source: string | null;
  readonly error?: string | null;
  readonly onSelectElement: (element: SelectedElement) => void;
  /** Context of the design: the section it illustrates, its versions. */
  readonly header?: ReactNode;
}

/** How much the device has to shrink to fit the pane; 1 where it cannot be measured. */
function useFitScale(element: HTMLElement | null, width: number): number {
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setAvailable(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return available > 0 ? Math.min(1, available / width) : 1;
}

export function DesignPreview({ title, screens, screen, onScreen, src, source, error = null, onSelectElement, header }: DesignPreviewProps): ReactElement {
  const [device, setDevice] = useState<Device>('desktop');
  const [zoom, setZoom] = useState(100);
  const [mode, setMode] = useState<Mode>('preview');
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const { width, height } = DEVICES[device];
  const scale = (useFitScale(stage, width) * zoom) / 100;

  function receive(message: BridgeMessage): void {
    if (message.type === 'select') onSelectElement(selectedElement(message));
    else if (message.type === 'navigate' && screens.includes(message.path)) onScreen(message.path);
  }

  function preview(): ReactElement {
    if (error !== null) {
      return (
        <p role="alert" className={styles.message}>
          {error}
        </p>
      );
    }
    if (src === null) return <Skeleton rows={6} />;
    if (!isIsolatedPreviewUrl(src, window.location.origin)) {
      return (
        <p role="alert" className={styles.message}>
          No se muestra este diseño: su dirección de vista previa no está aislada de Centurion.
        </p>
      );
    }
    return (
      <div className={styles.sizer} style={{ width: width * scale, height: height * scale }}>
        <DesignFrame key={src} src={src} title={`Vista previa aislada de «${title}»`} style={{ width, height, transform: `scale(${scale})` }} onMessage={receive} />
      </div>
    );
  }

  return (
    <div className={styles.preview}>
      <div className={styles.context}>
        {header}
        {screens.length > 1 ? (
          <SelectField label="Pantalla" hideLabel value={screen} options={screens.map((path) => ({ value: path, label: path }))} onChange={onScreen} />
        ) : null}
      </div>
      <div className={styles.toolbar}>
        <ToggleChips label="Dispositivo" options={DEVICE_OPTIONS} value={device} onChange={(value) => value && setDevice(value)} />
        <div role="group" aria-label="Zoom" className={styles.zoom}>
          <Button size="sm" className={styles.step} aria-label="Alejar" disabled={zoom <= ZOOM.min} onClick={() => setZoom(zoom - ZOOM.step)}>
            −
          </Button>
          <span className={styles.zoomValue}>{zoom} %</span>
          <Button size="sm" className={styles.step} aria-label="Acercar" disabled={zoom >= ZOOM.max} onClick={() => setZoom(zoom + ZOOM.step)}>
            +
          </Button>
        </div>
        <ToggleChips label="Qué ver" options={MODE_OPTIONS} value={mode} onChange={(value) => value && setMode(value)} />
      </div>
      {/* The preview stays mounted behind the source: going back must not reload the design. */}
      <div ref={setStage} className={styles.stage} hidden={mode !== 'preview'} tabIndex={0} role="region" aria-label="Lienzo del diseño">
        {preview()}
      </div>
      {mode === 'code' ? (
        <pre className={styles.code} tabIndex={0} role="region" aria-label={`Código de ${screen}`}>
          {source ?? 'Cargando…'}
        </pre>
      ) : null}
    </div>
  );
}
