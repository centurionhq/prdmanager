/**
 * The properties of the picked element (SDD-161 E-13, WO-952/1154, canvas states 03 and 10): each change is
 * seen on the screen as it is typed and kept when the field is confirmed. It writes through the floating bar's
 * own save, so a refused change is taken back the same way.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { DesignTextRun } from '@prdm/contracts';
import { Button } from '../../../components/Button/Button.js';
import { TextField } from '../../../components/TextField/TextField.js';
import { TokenPicker } from '../../../components/TokenPicker/TokenPicker.js';
import { offToken, shown, tokenOfColor, tokensFor, typedLength, type LengthToken, type Measure } from './design-values.js';
import type { ColorToken, SourceElement } from './element-source.js';
import styles from './ElementLayer.module.css';
import type { Styles } from './toolbar-items.js';
import { BASE_COLORS } from './toolbar-items.js';

export interface InspectorActions {
  /** Shows a text before it is saved; `null` gives the screen back. */
  readonly previewText: (text: string | null) => void;
  /** `false` when it could not be sent: what was typed stays to be confirmed again. */
  readonly text: (text: string) => boolean;
  readonly previewStyle: (styles: Record<string, string> | null) => void;
  readonly style: (styles: Record<string, string>) => boolean;
  readonly alt: (alt: string) => boolean;
  readonly move: (direction: 'up' | 'down') => void;
  readonly remove: () => void;
}

/** A text the screen would not take because it had changed meanwhile: it is kept to be applied or dropped. */
export interface Conflict {
  readonly text: string;
}

export interface ElementInspectorProps {
  readonly element: SourceElement;
  readonly styles: Styles;
  readonly colors: readonly ColorToken[];
  readonly lengths: readonly LengthToken[];
  readonly locked: boolean;
  readonly conflict: Conflict | null;
  readonly onDiscard: () => void;
  readonly actions: InspectorActions;
}

export const textOf = (runs: readonly DesignTextRun[]): string => runs.map((run) => run.text).join('');

interface FieldProps {
  readonly label: string;
  /** What the screen says now. */
  readonly value: string;
  readonly disabled: boolean;
  readonly multiline?: boolean;
  readonly suggestions?: readonly string[];
  /** Why what was typed cannot be saved. */
  readonly refused?: (text: string) => string | null;
  readonly onPreview?: (text: string | null) => void;
  readonly onSave: (text: string) => boolean;
}

/** A field that previews while it is typed and saves when it is confirmed. What was typed is not overwritten. */
function Field({ label, value, disabled, multiline, suggestions, refused, onPreview, onSave }: FieldProps): ReactElement {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(false);
  /** Sent and not yet read back: leaving the field does not send it again. */
  const sent = useRef<string | null>(null);

  useEffect(() => {
    sent.current = null;
    if (!dirty.current) setDraft(value);
  }, [value]);

  function type(text: string): void {
    setDraft(text);
    setError(null);
    dirty.current = text !== value;
    onPreview?.(refused?.(text) ? null : text);
  }

  function commit(): void {
    if (!dirty.current || draft === sent.current) return;
    const why = refused?.(draft) ?? null;
    if (why !== null) return setError(why);
    if (!onSave(draft)) return;
    sent.current = draft;
    dirty.current = false;
  }

  function cancel(): void {
    if (!dirty.current) return;
    dirty.current = false;
    setDraft(value);
    setError(null);
    onPreview?.(null);
  }

  return <TextField label={label} value={draft} multiline={multiline} rows={multiline ? 3 : undefined} disabled={disabled} suggestions={suggestions} error={error} onChange={type} onCommit={commit} onCancel={cancel} />;
}

const BASE = BASE_COLORS.map(([label, value]) => ({ name: label, value }));

function ColorField({ label, property, styles: now, colors, locked, actions }: { readonly label: string; readonly property: 'color' | 'background-color' } & Pick<ElementInspectorProps, 'styles' | 'colors' | 'locked' | 'actions'>): ReactElement {
  const own = colors.length > 0;
  const offered = own ? colors : BASE;
  const value = now[property];
  const token = tokenOfColor(value, colors);
  const transparent = !value || value === 'transparent' || /,\s*0\)$/.test(value);
  const note = token ? { text: `Token ${token.name}` } : own && !transparent ? { text: `${label}: fuera de token`, off: true } : null;
  return (
    <TokenPicker
      label={label}
      options={offered.map(({ name, value: swatch }) => ({ id: name, label: name.replace(/^--/, ''), swatch }))}
      selected={token?.name ?? null}
      note={note}
      disabled={locked}
      onSelect={(name) => actions.style({ [property]: own ? `var(${name})` : offered.find((color) => color.name === name)!.value })}
    />
  );
}

const MEASURES: Readonly<Record<string, { label: string; property: string; measure: Measure }>> = {
  size: { label: 'Tamaño', property: 'font-size', measure: 'size' },
  radius: { label: 'Radio', property: 'border-radius', measure: 'radius' },
  width: { label: 'Ancho', property: 'width', measure: 'width' },
  space: { label: 'Espaciado', property: 'padding', measure: 'space' },
};

export function ElementInspector({ element, styles: now, colors, lengths, locked, conflict, onDiscard, actions }: ElementInspectorProps): ReactElement {
  const { kind, runs } = element;
  const writable = (kind === 'text' || kind === 'button') && runs !== null;
  const measures = (kind === 'image' || kind === 'container' ? ['radius', 'width', 'space'] : kind === 'other' ? [] : ['size', 'radius', 'width', 'space']).map((id) => MEASURES[id]!);
  const off = measures.filter(({ property, measure }) => offToken(now[property] ?? '', lengths, measure));

  if (conflict) {
    return (
      <>
        <p role="alert" className={styles.conflict}>
          La pantalla cambió.
        </p>
        <p className={styles.inspectorNote}>La vista previa volvió a lo guardado. Tu texto sigue acá.</p>
        <Pending text={conflict.text} onApply={actions.text} onDiscard={onDiscard} />
      </>
    );
  }

  return (
    <>
      {locked ? <p className={styles.inspectorNote}>Está bloqueado: desbloquealo desde la barra para cambiarlo.</p> : null}
      {writable ? <Field label="Texto" value={textOf(runs)} multiline={textOf(runs).includes('\n')} disabled={locked} onPreview={actions.previewText} onSave={actions.text} /> : null}
      {kind === 'image' ? <Field label="Texto alternativo" value={element.alt} disabled={locked} onSave={actions.alt} /> : null}
      {kind === 'text' ? <ColorField label="Color del texto" property="color" styles={now} colors={colors} locked={locked} actions={actions} /> : null}
      {kind === 'button' || kind === 'container' ? <ColorField label="Color de fondo" property="background-color" styles={now} colors={colors} locked={locked} actions={actions} /> : null}
      <div className={styles.measures}>
        {measures.map(({ label, property, measure }) => (
          <Field
            key={property}
            label={label}
            value={shown(now[property] ?? '')}
            disabled={locked}
            suggestions={tokensFor(lengths, measure).map((token) => `var(${token.name})`)}
            refused={(text) => (typedLength(text) === null ? 'Escribí un número, por ejemplo 14 px.' : null)}
            onPreview={(text) => actions.previewStyle(text === null ? null : { [property]: typedLength(text)! })}
            onSave={(text) => actions.style({ [property]: typedLength(text)! })}
          />
        ))}
      </div>
      {off.map(({ label }) => (
        <p key={label} className={styles.offToken}>
          {label}: fuera de token
        </p>
      ))}
      {locked ? null : (
        <>
          <p className={styles.inspectorNote}>Texto, estilos y atributos se ven al instante y se guardan al confirmar el campo. No gasta tokens.</p>
          <div className={styles.structure}>
            <Button size="sm" disabled={element.previousId === null} onClick={() => actions.move('up')}>
              Subir
            </Button>
            <Button size="sm" disabled={element.nextId === null} onClick={() => actions.move('down')}>
              Bajar
            </Button>
            <Button size="sm" variant="destructive" onClick={actions.remove}>
              Eliminar
            </Button>
          </div>
          <p className={styles.inspectorNote}>Mover o eliminar se ve al guardar.</p>
        </>
      )}
    </>
  );
}

function Pending({ text, onApply, onDiscard }: { readonly text: string; readonly onApply: (text: string) => void; readonly onDiscard: () => void }): ReactElement {
  const [draft, setDraft] = useState(text);
  return (
    <>
      <TextField label="Texto" value={draft} onChange={setDraft} multiline={draft.includes('\n')} />
      <Button variant="primary" onClick={() => onApply(draft)}>
        Aplicar mi texto
      </Button>
      <Button variant="ghost" onClick={onDiscard}>
        Descartar
      </Button>
    </>
  );
}
