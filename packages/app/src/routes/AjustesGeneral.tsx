/**
 * `/o/:orgSlug/p/:projectSlug/ajustes/general` (SDD-013 §"Shell y router", SDD-189, WO-1404): the project's
 * identity (read-only), «Repositorio y commits», one triage choice and a folded «Avanzado» with the folders per
 * document kind, the ignore patterns and the four triage numbers. What another process decides (grandfathered
 * documents, GitHub ids, hash algorithm) is not shown; GitHub appears as connected (and which repository) or not.
 * Without `manage_project_settings` the same screen is read-only and offers no save.
 *
 * The form's rules live in `lib/project-settings-form.ts` and mirror `projectSettingsSchema`. The PATCH is a total
 * replacement (`updateProjectSettings`, SDD-006 / WO-107), so the request always carries the COMPLETE settings
 * object -- including the fields this screen does not show. Validation runs on submit, not on every key, so a
 * project without folders never opens the screen full of red.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { can } from '@prdm/contracts';
import { updateProjectSettings } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { Button, CheckboxField, Notice, NumberedCard, OptionPlates, ReadOnlyField, SettingsHeader, SettingsSection, TextField } from '../components/index.js';
import { FormError } from '../components/FormError.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import {
  FOLDER_FIELDS,
  toForm,
  toSettings,
  validateForm,
  type ProjectSettingsForm,
} from '../lib/project-settings-form.js';
import { applyPreset, presetOf, TRIAGE_PRESETS, type TriagePreset } from '../lib/triage-preset.js';
import { useProjectShellContext } from './ProjectShell.js';
import styles from './AjustesGeneral.module.css';
import { ajustesMessages } from './ajustes.messages.js';

export function AjustesGeneral(): ReactElement {
  const t = ajustesMessages().general;
  const { orgSlug, projectSlug, project, currentOrg, subject } = useProjectShellContext();
  const canEdit = can(subject, 'manage_project_settings');
  const [form, setForm] = useState<ProjectSettingsForm>(() => toForm(project.settings));
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  useDocumentTitle(t.documentTitle);

  const errors = attempted ? validateForm(form) : {};

  function patch(change: Partial<ProjectSettingsForm>): void {
    setForm((current) => ({ ...current, ...change }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canEdit) return;
    setError(null);
    setSaved(false);
    setAttempted(true);
    const invalid = Object.keys(validateForm(form));
    // An error inside the folded block would be a save that silently does nothing.
    if (invalid.some((field) => field.startsWith('folders.') || field.startsWith('triage.'))) setAdvancedOpen(true);
    if (invalid.length > 0) return;

    setSubmitting(true);
    try {
      const updated = await updateProjectSettings(orgSlug, projectSlug, { settings: toSettings(form) });
      setForm(toForm(updated.settings));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const preset = presetOf(form.triage);

  return (
    <form className={styles.screen} onSubmit={handleSubmit} noValidate>
      <SettingsHeader
        group="project"
        title={t.title}
        subtitle={t.subtitle}
        actions={
          canEdit ? (
            <Button type="submit" variant="primary" disabled={submitting}>
              {t.save}
            </Button>
          ) : null
        }
      />
      <FormError message={error} />
      {saved ? (
        <p role="status" className={styles.saved}>
          {t.saved}
        </p>
      ) : null}

      {canEdit ? null : <Notice>{t.readOnly}</Notice>}

      <fieldset className={styles.fields} disabled={!canEdit}>
        <NumberedCard number="01" title={t.identityTitle} description={t.identityDescription}>
          <div className={styles.grid}>
            <ReadOnlyField label={t.project} value={project.name} hint={t.projectHint} />
            <ReadOnlyField label={t.organization} value={currentOrg.name} hint={t.organizationHint} />
            <div className={styles.wide}>
              <ReadOnlyField label={t.identifier} value={project.slug} mono hint={t.identifierHint(`${orgSlug}/${project.slug}`)} />
            </div>
          </div>
        </NumberedCard>

        <NumberedCard number="02" title={t.repositoryTitle} description={t.repositoryDescription}>
          <div role="group" aria-label={t.github} className={styles.repo}>
            <span className={styles.repoLine}>
              <span className={styles.repoName}>GitHub</span>
              <span className={styles.badge}>
                <span className={form.githubRepository === '' ? styles.markOff : styles.markOn} aria-hidden="true" />
                {form.githubRepository === '' ? t.notConnected : t.connected}
              </span>
              {form.githubRepository === '' ? null : <span className={`id ${styles.repoId}`}>{form.githubRepository}</span>}
            </span>
            <span className={styles.repoHint}>{t.githubHint}</span>
          </div>
          <TextField
            label={t.branch}
            value={form.defaultBranch}
            onChange={(defaultBranch) => patch({ defaultBranch })}
            required
            mono
            error={errors.defaultBranch}
            hint={t.branchHint}
          />
          <div className={styles.grid}>
            <TextField
              label={t.maxCommits}
              value={form.git.maxCommits}
              onChange={(maxCommits) => patch({ git: { ...form.git, maxCommits } })}
              inputMode="numeric"
              error={errors['git.maxCommits']}
              hint={t.maxCommitsHint}
            />
            <TextField
              label={t.since}
              value={form.git.enforceRefsSince}
              onChange={(enforceRefsSince) => patch({ git: { ...form.git, enforceRefsSince } })}
              mono
              error={errors['git.enforceRefsSince']}
              hint={t.sinceHint}
            />
          </div>
          <div className={styles.enforce}>
            <CheckboxField
              label={t.enforce}
              hint={t.enforceHint}
              checked={form.git.enforceRefs}
              onChange={(enforceRefs) => patch({ git: { ...form.git, enforceRefs } })}
            />
          </div>
        </NumberedCard>

        <NumberedCard number="03" title={t.triageTitle} description={t.triageDescription}>
          <OptionPlates
            label={t.triageGroup}
            layout="stack"
            marker
            chosenBadge={t.chosen}
            value={preset}
            options={TRIAGE_PRESETS.map((value) => ({ value, ...t.presets[value] }))}
            onChange={(value) => patch({ triage: applyPreset(form.triage, value as TriagePreset) })}
          />
          {preset === null ? <p className={styles.note}>{t.customTriage}</p> : null}
        </NumberedCard>

        <details className={styles.advanced} open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
          <summary className={styles.summary}>
            <span className={styles.summaryHead}>
              <span className={styles.summaryNumber} aria-hidden="true">
                04
              </span>
              <span className={styles.summaryTitle}>{t.advancedTitle}</span>
              <span className={styles.summaryText}>{t.advancedDescription}</span>
            </span>
            <svg className={styles.chevron} viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M7.5 4.5 13 10l-5.5 5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" />
            </svg>
          </summary>
          <div className={styles.advancedBody}>
            <SettingsSection title={t.foldersTitle} description={t.foldersDescription}>
              <div className={styles.grid}>
                {FOLDER_FIELDS.map(({ kind, label }) => (
                  <TextField
                    key={kind}
                    label={label}
                    value={form.folders[kind]}
                    onChange={(value) => patch({ folders: { ...form.folders, [kind]: value } })}
                    mono
                    error={errors[`folders.${kind}`]}
                  />
                ))}
              </div>
            </SettingsSection>

            <SettingsSection title={t.ignoredTitle} description={t.ignoredDescription}>
              <TextField
                label={t.patterns}
                value={form.ignore}
                onChange={(ignore) => patch({ ignore })}
                multiline
                rows={4}
                mono
                hint={t.patternsHint}
              />
            </SettingsSection>

            <SettingsSection title={t.numbersTitle} description={t.numbersDescription}>
              <div className={styles.grid}>
                <TextField
                  label={t.minScore}
                  value={form.triage.autoLinkMinScore}
                  onChange={(autoLinkMinScore) => patch({ triage: { ...form.triage, autoLinkMinScore } })}
                  inputMode="decimal"
                  error={errors['triage.autoLinkMinScore']}
                  hint={t.minScoreHint}
                />
                <TextField
                  label={t.margin}
                  value={form.triage.autoLinkMargin}
                  onChange={(autoLinkMargin) => patch({ triage: { ...form.triage, autoLinkMargin } })}
                  inputMode="decimal"
                  error={errors['triage.autoLinkMargin']}
                  hint={t.marginHint}
                />
                <TextField
                  label={t.maxCandidates}
                  value={form.triage.maxCandidates}
                  onChange={(maxCandidates) => patch({ triage: { ...form.triage, maxCandidates } })}
                  inputMode="numeric"
                  error={errors['triage.maxCandidates']}
                  hint={t.maxCandidatesHint}
                />
                <TextField
                  label={t.minTerms}
                  value={form.triage.minMatchedTerms}
                  onChange={(minMatchedTerms) => patch({ triage: { ...form.triage, minMatchedTerms } })}
                  inputMode="numeric"
                  error={errors['triage.minMatchedTerms']}
                  hint={t.minTermsHint}
                />
              </div>
            </SettingsSection>
          </div>
        </details>
      </fieldset>
    </form>
  );
}
