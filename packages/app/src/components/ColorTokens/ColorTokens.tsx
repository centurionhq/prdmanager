/**
 * The colors of a design system, light and dark, with their contrast written out and not only colored
 * (SDD-153, WO-1016, canvas `Construir-Sistema-Editar.dc.html`). Low contrast warns and offers a value;
 * it never stops a save.
 */
import { useState, type ReactElement } from 'react';
import { readableColor } from '@prdm/contracts';
import { useMediaQuery } from '../../lib/use-media-query';
import { Button } from '../Button/Button';
import { ToggleChips } from '../ToggleChips/ToggleChips';
import { backgroundOf, colorNames, contrastFailures, judgeColor, ratioLabel, themeGroup, type ColorGroups, type Theme } from './contrast-report';
import { TokenForm } from './TokenForm';
import { resolveToken, tokenLabel } from './token-values';
import styles from './ColorTokens.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface ColorTokensProps {
  readonly colors: ColorGroups;
  /** Without it the colors are only read. Rejects with the message to show. */
  readonly onSave?: (colors: ColorGroups) => Promise<void>;
}

const THEMES: readonly Theme[] = ['light', 'dark'];

function Swatch({ colors, theme, name }: { readonly colors: ColorGroups; readonly theme: Theme; readonly name: string }): ReactElement {
  const paint = resolveToken('color', themeGroup(colors, theme)[name], themeGroup(colors, theme));
  return <span className={styles.swatch} aria-hidden="true" style={paint ? { background: paint } : undefined} />;
}

function Value({ colors, theme, name }: { readonly colors: ColorGroups; readonly theme: Theme; readonly name: string }): ReactElement {
  return (
    <span className={styles.cell}>
      <Swatch colors={colors} theme={theme} name={name} />
      <span className={styles.text}>
        {theme === 'light' ? <strong>{tokenLabel(name)}</strong> : null} <code>{themeGroup(colors, theme)[name] ?? '—'}</code>
      </span>
    </span>
  );
}

export function ColorTokens({ colors, onSave }: ColorTokensProps): ReactElement {
  const [editing, setEditing] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const narrow = useMediaQuery('(max-width: 767px)');
  const [theme, setTheme] = useState<Theme>('light');
  const names = colorNames(colors);
  const [weakest] = contrastFailures(colors);
  const offered = weakest ? readableColor(resolveToken('color', themeGroup(colors, weakest.theme)[weakest.name], themeGroup(colors, weakest.theme))!, backgroundOf(colors, weakest.theme)) : null;

  const written = (name: string, values: Partial<Record<Theme, string>>): ColorGroups => {
    const next = { light: { ...colors.light }, dark: { ...colors.dark } };
    for (const [key, value] of Object.entries(values) as [Theme, string][]) {
      if (value.trim() === '') delete next[key][name];
      else next[key][name] = value.trim();
    }
    return next;
  };

  function use(name: string, in_: Theme, value: string): void {
    setFailure(null);
    // A color the dark theme only inherits, and reads well there, keeps its value there.
    const inherited = in_ === 'light' && colors.dark[name] === undefined;
    const dark = judgeColor(colors, 'dark', name);
    const kept = inherited && dark.kind === 'ratio' && dark.ok ? { dark: colors.light[name]! } : {};
    onSave!(written(name, { [in_]: value, ...kept })).catch((error: unknown) => setFailure(error instanceof Error ? error.message : String(error)));
  }

  if (names.length === 0) return <p className={styles.hint}>{canvasMessages().noColors}</p>;
  const t = canvasMessages();
  return (
    <div className={styles.colors}>
      {narrow ? <ToggleChips label={t.theme} options={THEMES.map((value) => ({ value, label: t.themes[value] }))} value={theme} onChange={(next) => next && setTheme(next)} /> : null}
      <ul className={styles.list} aria-label={t.colors}>
        {names.map((name) => {
          const shown: Theme = narrow ? theme : 'light';
          const judged = judgeColor(colors, shown, name);
          return (
            <li key={name} className={styles.row}>
              {narrow ? (
                <span className={styles.cell}>
                  <Swatch colors={colors} theme={theme} name={name} />
                  <span className={styles.text}>
                    <strong>{tokenLabel(name)}</strong> <code>{themeGroup(colors, theme)[name] ?? '—'}</code>
                  </span>
                </span>
              ) : (
                <>
                  <Value colors={colors} theme="light" name={name} />
                  <Value colors={colors} theme="dark" name={name} />
                </>
              )}
              <span className={judged.kind === 'ratio' ? (judged.ok ? styles.ok : styles.bad) : styles.hint}>{ratioLabel(judged)}</span>
              {onSave ? (
                <Button variant="ghost" size="sm" aria-label={t.editToken(tokenLabel(name))} onClick={() => setEditing(name)}>
                  {t.edit}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {onSave && editing !== null ? (
        <TokenForm
          key={editing}
          title={t.editToken(tokenLabel(editing))}
          fields={[
            { key: 'light', label: t.themes.light, value: colors.light[editing] ?? '' },
            { key: 'dark', label: t.themes.dark, value: colors.dark[editing] ?? '' },
          ]}
          onSave={(values) => onSave(written(editing, values)).then(() => setEditing(null))}
          onCancel={() => setEditing(null)}
        />
      ) : null}
      {weakest ? (
        <div className={styles.warning} role="status">
          <p>
            {t.lowContrast(tokenLabel(weakest.name), weakest.theme === 'dark')}
          </p>
          {onSave && offered ? <Button onClick={() => use(weakest.name, weakest.theme, offered)}>{t.use(offered)}</Button> : null}
        </div>
      ) : null}
      {failure ? (
        <p role="alert" className={styles.bad}>
          {failure}
        </p>
      ) : null}
    </div>
  );
}
