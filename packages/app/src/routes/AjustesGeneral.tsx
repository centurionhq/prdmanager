/**
 * `/o/:orgSlug/p/:projectSlug/ajustes/general` (SDD-013 §"Shell y router", SDD-090 WO-702): the project's
 * configuration in the seven groups `AjustesGeneral.dc.html` draws (WO-701). Identity (group 1) and what another
 * process decides (group 7: grandfathered documents, GitHub linkage, hash algorithm) are read-only; the branch,
 * the folders per document kind, the ignore patterns, the git rules and the triage thresholds are edited here.
 *
 * The form's rules live in `lib/project-settings-form.ts` and mirror `projectSettingsSchema`. The PATCH is a total
 * replacement (`updateProjectSettings`, SDD-006 / WO-107), so the request always carries the COMPLETE settings
 * object -- including the fields this screen only shows. Validation runs on submit, not on every key, so a project
 * without folders never opens the screen full of red. The project name is read-only: no endpoint renames a project.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { updateProjectSettings } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { Button, CheckboxField, Panel, ReadOnlyField, SectionHeader, SettingsSection, TextField } from '../components/index.js';
import { FormError } from '../components/FormError.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import {
  FOLDER_FIELDS,
  toForm,
  toSettings,
  validateForm,
  type ProjectSettingsForm,
} from '../lib/project-settings-form.js';
import { useProjectShellContext } from './ProjectShell.js';
import styles from './AjustesGeneral.module.css';
import { ajustesMessages } from './ajustes.messages.js';

export function AjustesGeneral(): ReactElement {
  const t = ajustesMessages().general;
  const { orgSlug, projectSlug, project, currentOrg } = useProjectShellContext();
  const [form, setForm] = useState<ProjectSettingsForm>(() => toForm(project.settings));
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useDocumentTitle(t.documentTitle);

  const errors = attempted ? validateForm(form) : {};

  function patch(change: Partial<ProjectSettingsForm>): void {
    setForm((current) => ({ ...current, ...change }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setSaved(false);
    setAttempted(true);
    if (Object.keys(validateForm(form)).length > 0) return;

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

  const grandfathered = form.grandfathered.map((doc) => doc.id).join(', ');

  return (
    <div className={styles.screen}>
      <SectionHeader title={t.title} subtitle={t.subtitle} />

      <Panel>
        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          <SettingsSection title={t.identityTitle} description={t.identityDescription}>
            <ReadOnlyField label={t.project} value={project.name} />
            <ReadOnlyField label={t.organization} value={currentOrg.name} />
            <ReadOnlyField label={t.identifier} value={project.slug} mono hint={t.identifierHint(`${orgSlug}/${project.slug}`)} />
          </SettingsSection>

          <SettingsSection title={t.branchTitle} description={t.branchDescription}>
            <TextField
              label={t.branch}
              value={form.defaultBranch}
              onChange={(defaultBranch) => patch({ defaultBranch })}
              required
              error={errors.defaultBranch}
              hint={t.branchHint}
            />
          </SettingsSection>

          <SettingsSection
            title={t.foldersTitle}
            description={t.foldersDescription}
          >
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

          <SettingsSection title={t.gitTitle} description={t.gitDescription}>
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
            <CheckboxField
              label={t.enforce}
              checked={form.git.enforceRefs}
              onChange={(enforceRefs) => patch({ git: { ...form.git, enforceRefs } })}
            />
          </SettingsSection>

          <SettingsSection title={t.triageTitle} description={t.triageDescription}>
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

          <SettingsSection
            title={t.otherTitle}
            description={t.otherDescription}
          >
            <ReadOnlyField
              label={t.grandfathered}
              value={grandfathered === '' ? t.none : grandfathered}
              mono={grandfathered !== ''}
              note={t.notEditable}
              hint={t.grandfatheredHint}
            />
            <ReadOnlyField
              label={t.repository}
              value={form.githubRepository === '' ? t.notLinked : form.githubRepository}
              mono
              note={t.notEditable}
              hint={t.repositoryHint}
            />
            <div className={styles.grid}>
              <ReadOnlyField
                label={t.repositoryId}
                value={form.githubRepositoryId === '' ? t.notLinked : form.githubRepositoryId}
                mono
                hint={t.linkHint}
              />
              <ReadOnlyField
                label={t.ownerId}
                value={form.githubOwnerId === '' ? t.notLinked : form.githubOwnerId}
                mono
                hint={t.linkHint}
              />
            </div>
            <ReadOnlyField
              label={t.hashVersion}
              value={form.hashAlgoVersion}
              mono
              hint={t.hashHint}
            />
          </SettingsSection>

          <FormError message={error} />
          <div className={styles.actions}>
            {saved ? (
              <p role="status" className={styles.saved}>
                {t.saved}
              </p>
            ) : null}
            <Button type="submit" variant="primary" disabled={submitting}>
              {t.save}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}
