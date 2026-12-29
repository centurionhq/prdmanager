/**
 * The shared styles of the chosen design (SDD-142 F3-10, WO-956, canvas `Construir-Lienzo-Edicion*`, state 12):
 * its accent color, for every screen at once, kept as one revision that can be taken back. The drawing has no
 * scale, density or theme, so there are none.
 */
import { useState, type ReactElement } from 'react';
import type { DesignFile, DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { tweakDesign } from '../../api/design-edit.js';
import { getDesign, getDesignFile } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { Button } from '../../components/Button/Button.js';
import { Skeleton } from '../../components/Skeleton/Skeleton.js';
import { TokenPicker } from '../../components/TokenPicker/TokenPicker.js';
import { sameColor } from './element/design-values.js';
import { colorTokens, type ColorToken } from './element/element-source.js';
import styles from './element/ElementLayer.module.css';
import type { StyleChange } from './element/use-changed-elements.js';
import { useLoad } from './use-load.js';

export interface TweaksProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly design: DesignProject;
  /** The last change made from here, while it is what an undo would take back. */
  readonly made: StyleChange | null;
  readonly onTweaked: (change: StyleChange) => void;
  readonly onChanged: () => void;
  readonly onUndo: () => void;
  readonly busy: boolean;
}

/** By name, in this order: nothing else says which color of a design is its accent. */
const ACCENTS = [/acc?ent|acento/i, /primar/i, /marca|brand/i];
const accentOf = (colors: readonly ColorToken[]): ColorToken | null => ACCENTS.map((name) => colors.find((color) => name.test(color.name))).find(Boolean) ?? null;
const bare = (name: string): string => name.replace(/^--/, '');

export function Tweaks({ orgSlug, projectSlug, design, made, onTweaked, onChanged, onUndo, busy }: TweaksProps): ReactElement {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useLoad(`${design.id}:${design.revision}`, async () => {
    const { files } = await getDesign(orgSlug, projectSlug, design.id);
    const styled = files.filter((file: DesignFile) => /\.(css|html)$/.test(file.path)).sort((a, b) => Number(b.path.endsWith('.css')) - Number(a.path.endsWith('.css'))).slice(0, 8);
    const sources = await Promise.all(styled.map(async (file) => ({ path: file.path, content: (await getDesignFile(orgSlug, projectSlug, design.id, file.path)).content })));
    return { sources, screens: files.filter((file: DesignFile) => file.path.endsWith('.html')).length, revision: design.revision };
  });
  const current = read.data && read.dataKey?.startsWith(`${design.id}:`) ? read.data : null;
  if (!current) return read.error ? <p role="alert">{errorMessage(read.error)}</p> : <Skeleton rows={4} />;

  const colors = colorTokens(current.sources.map((source) => source.content));
  const accent = accentOf(colors);
  if (!accent) return <p className={styles.inspectorNote}>Este diseño no declara un color de acento.</p>;
  const like = colors.find((color) => color.name !== accent.name && sameColor(color.value, accent.value)) ?? accent;
  const declaring = current.sources.filter((source) => new RegExp(`(?<![\\w-])${accent.name}\\s*:`).test(source.content)).map((source) => source.path);
  // Declared by each screen for itself, there is no one file to name.
  const declared = declaring.length === 1 ? declaring[0]! : 'cada una de las que lo declaran';
  const many = made && made.screens.length > 1 ? made.screens.length : 0;

  function pick(name: string): void {
    const value = colors.find((color) => color.name === name)!.value;
    if (sameColor(value, accent!.value) || saving) return;
    setSaving(true);
    setProblem(null);
    tweakDesign(orgSlug, projectSlug, design.id, { expectedRevision: current!.revision, changes: [{ name: accent!.name, value }] })
      .then(
        ({ revision, screens }) => onTweaked({ designId: design.id, revision, screens, variables: [accent!.name] }),
        (error: unknown) => setProblem(error instanceof ApiClientError && error.status === 409 ? 'El diseño cambió mientras tanto y no se guardó. Ya lo volvimos a leer.' : errorMessage(error)),
      )
      .finally(() => {
        setSaving(false);
        onChanged();
      });
  }

  return (
    <>
      <p className={styles.inspectorNote}>Valen para todas las pantallas de este diseño.</p>
      <TokenPicker
        label="Color de acento"
        options={colors.map((color) => ({ id: color.name, label: bare(color.name), swatch: color.value }))}
        selected={like.name}
        note={{ text: `Token ${like.name}` }}
        disabled={saving || busy || read.dataKey !== `${design.id}:${design.revision}`}
        onSelect={pick}
      />
      <p className={styles.inspectorNote}>
        Se ve al instante en {current.screens === 1 ? 'la pantalla' : `las ${current.screens} pantallas`} y se guarda en {declared}.
      </p>
      {problem !== null ? (
        <p role="alert" className={styles.conflict}>
          {problem}
        </p>
      ) : null}
      {made ? (
        <Button size="sm" disabled={busy} onClick={onUndo}>
          <span aria-hidden="true">↶ </span>
          {many ? `Deshacer en las ${many}` : 'Deshacer'}
        </Button>
      ) : null}
    </>
  );
}
