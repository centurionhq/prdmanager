/**
 * The single triage choice of Ajustes/General (PRD-056, SDD-189): three presets over the two numbers that
 * decide an automatic link. The server keeps reading the four numbers; candidates and terms are never touched
 * by a choice. Pure: no React.
 */
import type { ProjectSettingsForm } from './project-settings-form.js';

export type TriagePreset = 'never' | 'clear' | 'broad';
type Triage = ProjectSettingsForm['triage'];

/** `never` is a score no candidate reaches, so its margin is irrelevant and left as it was. */
const PRESETS: Readonly<Record<TriagePreset, { readonly score: number; readonly margin: number | null }>> = {
  never: { score: 1_000_000, margin: null },
  clear: { score: 0.5, margin: 1.05 },
  broad: { score: 0.25, margin: 1 },
};

export const TRIAGE_PRESETS: readonly TriagePreset[] = ['never', 'clear', 'broad'];

/** `null`: the numbers match no preset («personalizado»). */
export function presetOf(triage: Triage): TriagePreset | null {
  const score = Number(triage.autoLinkMinScore);
  const margin = Number(triage.autoLinkMargin);
  return TRIAGE_PRESETS.find((name) => PRESETS[name].score === score && (PRESETS[name].margin ?? margin) === margin) ?? null;
}

export function applyPreset(triage: Triage, name: TriagePreset): Triage {
  const { score, margin } = PRESETS[name];
  return {
    ...triage,
    autoLinkMinScore: String(score),
    autoLinkMargin: margin === null ? triage.autoLinkMargin : String(margin),
  };
}
