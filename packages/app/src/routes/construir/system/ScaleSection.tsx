/**
 * Typography, spacing, radii and shadows, each with a live sample (SDD-153, WO-1017, canvas
 * `Construir-Sistema-Editar.dc.html`). The server's refusal of a value shows by the field.
 */
import { useState, type CSSProperties, type ReactElement } from 'react';
import { Button } from '../../../components/Button/Button.js';
import { TokenForm } from '../../../components/ColorTokens/TokenForm.js';
import { resolveToken, tokenLabel, type TokenGroup } from '../../../components/ColorTokens/token-values.js';
import type { TokenSectionProps } from './ColorSection.js';
import styles from './System.module.css';

export type ScaleKind = 'typography' | 'spacing' | 'radius' | 'shadow';

const LENGTH = /^-?[\d.]+(px|rem|em|%|vw|vh|ch)$|^(calc|clamp|min|max)\(/;

/** The value comes through the grammar before it reaches a style. */
function Sample({ kind, name, group }: { readonly kind: ScaleKind; readonly name: string; readonly group: TokenGroup }): ReactElement {
  const value = resolveToken(kind, group[name], group);
  if (value === null) return <span className={styles.meta}>sin muestra</span>;
  if (kind === 'typography') {
    const isSize = LENGTH.test(value);
    const style: CSSProperties = isSize ? { fontSize: value } : /[a-z"']/i.test(value) ? { fontFamily: value } : {};
    return <span style={style}>{isSize ? 'Título' : 'Texto 0123'}</span>;
  }
  if (kind === 'spacing') return <span className={styles.bar} style={{ width: value }} aria-hidden="true" />;
  return <span className={styles.box} style={kind === 'radius' ? { borderRadius: value } : { boxShadow: value }} aria-hidden="true" />;
}

export function ScaleSection({ tokens, onSave, kinds }: TokenSectionProps & { readonly kinds: readonly ScaleKind[] }): ReactElement {
  const [editing, setEditing] = useState<{ kind: ScaleKind; name: string } | null>(null);
  const rows = kinds.flatMap((kind) => Object.keys(tokens[kind]).map((name) => ({ kind, name })));
  if (rows.length === 0) return <p className={styles.note}>Este sistema no tiene valores en esta categoría.</p>;

  return (
    <div className={styles.stack}>
      <ul className={styles.list} aria-label="Valores">
        {rows.map(({ kind, name }) => (
          <li key={`${kind}${name}`} className={styles.row}>
            <span className={styles.token}>
              <strong>{tokenLabel(name)}</strong>
              <code>{tokens[kind][name]}</code>
            </span>
            <span className={styles.sample}>
              <Sample kind={kind} name={name} group={tokens[kind]} />
            </span>
            {onSave ? (
              <Button variant="ghost" size="sm" aria-label={`Editar ${tokenLabel(name)}`} onClick={() => setEditing({ kind, name })}>
                Editar
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {onSave && editing ? (
        <TokenForm
          key={`${editing.kind}${editing.name}`}
          title={`Editar ${tokenLabel(editing.name)}`}
          fields={[{ key: 'value', label: 'Valor', value: tokens[editing.kind][editing.name] ?? '' }]}
          onSave={({ value }) => onSave({ ...tokens, [editing.kind]: { ...tokens[editing.kind], [editing.name]: value!.trim() } }).then(() => setEditing(null))}
          onCancel={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
