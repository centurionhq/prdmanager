/**
 * How each color of a system reads on the system's own background, in each theme (SDD-153, WO-1016).
 * Backgrounds, borders and the like are not text, so they are not judged.
 */
import { contrastOfColors } from '@prdm/contracts';
import { resolveToken, tokenLabel, type TokenGroup } from './token-values';
import { canvasMessages } from '../canvas.messages.js';
import { formatNumber } from '../../i18n/format.js';

export type Theme = 'light' | 'dark';

export interface ColorGroups {
  readonly light: TokenGroup;
  readonly dark: TokenGroup;
}

export const AA_TEXT = 4.5;
const BACKGROUNDS = ['--bg', '--background', '--color-bg', '--color-background', '--fondo', '--surface', '--color-surface', '--superficie'];
const NOT_TEXT = /bg|background|fondo|surface|superficie|border|regla|linea|line|scrim|shadow|sombra|seleccion|selection|diff|relleno|tinte|contrast/;
const FALLBACK: Readonly<Record<Theme, string>> = { light: '#FFFFFF', dark: '#000000' };

export type Judgement = { readonly kind: 'ratio'; readonly ratio: number; readonly ok: boolean } | { readonly kind: 'not-text' } | { readonly kind: 'unreadable' } | { readonly kind: 'missing' };

/** A dark theme only says what changes: the rest is the light one's. */
export const themeGroup = (colors: ColorGroups, theme: Theme): TokenGroup => (theme === 'light' ? colors.light : { ...colors.light, ...colors.dark });

export function backgroundOf(colors: ColorGroups, theme: Theme): string {
  const group = themeGroup(colors, theme);
  const name = BACKGROUNDS.find((candidate) => Object.hasOwn(group, candidate));
  return (name ? resolveToken('color', group[name], group) : null) ?? FALLBACK[theme];
}

export function judgeColor(colors: ColorGroups, theme: Theme, name: string): Judgement {
  const value = themeGroup(colors, theme)[name];
  if (value === undefined) return { kind: 'missing' };
  if (NOT_TEXT.test(name)) return { kind: 'not-text' };
  const solid = resolveToken('color', value, themeGroup(colors, theme));
  const found = solid === null ? null : contrastOfColors(solid, backgroundOf(colors, theme));
  return found?.kind === 'ratio' ? { kind: 'ratio', ratio: found.ratio, ok: found.ratio >= AA_TEXT } : { kind: 'unreadable' };
}

export function ratioLabel(judgement: Judgement): string {
  const t = canvasMessages();
  if (judgement.kind === 'not-text') return t.backgroundOrBorder;
  if (judgement.kind === 'unreadable') return t.cannotCompute;
  if (judgement.kind === 'missing') return t.noValue;
  const ratio = formatNumber(judgement.ratio, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${ratio}:1 · ${judgement.ok ? t.meetsAA : t.failsAA}`;
}

export const colorNames = (colors: ColorGroups): string[] => [...new Set([...Object.keys(colors.light), ...Object.keys(colors.dark)])];

export interface ContrastFailure {
  readonly name: string;
  readonly theme: Theme;
  readonly ratio: number;
}

export function contrastFailures(colors: ColorGroups): ContrastFailure[] {
  return (['light', 'dark'] as const).flatMap((theme) =>
    colorNames(colors).flatMap((name): ContrastFailure[] => {
      const found = judgeColor(colors, theme, name);
      return found.kind === 'ratio' && !found.ok ? [{ name, theme, ratio: found.ratio }] : [];
    }),
  );
}

export function contrastWarnings(colors: ColorGroups): string[] {
  const names = [...new Set(contrastFailures(colors).map((failure) => tokenLabel(failure.name)))];
  if (names.length === 0) return [];
  const t = canvasMessages();
  return [t.contrastWarning(names.length, names.map((name) => t.quoted(name)).join(t.listSeparator))];
}
