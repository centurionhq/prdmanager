/**
 * `/o/:orgSlug/p/:projectSlug/ajustes/perfil` (SDD-013 §"Shell y router"): the new home for signing out,
 * now that the persistent `AppShell` sidebar no longer has a "Cerrar sesión" button of its own (the
 * mock's own canvas keeps the sidebar to navigation + the person's own name/role, no actions).
 *
 * WO-365: the canvas (`AjustesPerfil.dc.html`) also shows an editable name and a read-only handle.
 * Name stays read-only here too — `packages/server/src/auth/allowlist.ts` explicitly excludes
 * better-auth's own `/update-user` (grouped there with `/change-email`/`/delete-user`, none of them
 * reachable over HTTP), so there is no real endpoint this screen could call; inventing one is outside
 * this WO's `packages/app/**`-only scope.
 *
 * WO-432 (PRD-009, discovered while archiving PRD-008's own orphaned work orders): the handle
 * (`user_profile.handle`, the `dev:<handle>` actor identity `claim_work_order`/`complete_work_order`/
 * `archive_work_order` require of every human token — see `packages/server/src/api/project-work-orders.ts`)
 * is now set-once here via `POST /api/app/profile/handle`. It stays immutable once set (enforced in the
 * database, `packages/db/src/schema/user-profile.ts`), so once `getProfile` reports one, this screen only
 * ever displays it — never a second form to change it.
 *
 * SDD-189/PRD-056: shows exactly name, email, handle, language and signing out; the language is chosen with the
 * app's one `LanguagePicker`.
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import type { AuthUser } from '../api/auth.js';
import { Button, NumberedCard, ReadOnlyField, SettingsHeader, TextField } from '../components/index.js';
import { getProfile, getSession, setProfileHandle, signOut } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { FormError } from '../components/FormError.js';
import { LanguagePicker } from '../components/LanguagePicker/LanguagePicker.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { getLocale, type Locale } from '../i18n/index.js';
import { saveAccountLocale } from '../lib/account-locale.js';
import styles from './AjustesPerfil.module.css';
import { ajustesMessages } from './ajustes.messages.js';

const HANDLE_FORM_ID = 'profile-handle';

export function AjustesPerfil(): ReactElement {
  const t = ajustesMessages().profile;
  const navigate = useNavigate();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [handle, setHandle] = useState<string | null | undefined>(undefined);
  const [handleInput, setHandleInput] = useState('');
  const [submittingHandle, setSubmittingHandle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [handleError, setHandleError] = useState<string | null>(null);
  const [savingLocale, setSavingLocale] = useState(false);
  useDocumentTitle(t.documentTitle);

  useEffect(() => {
    getSession()
      .then((session) => setUser(session?.user ?? null))
      .catch((err: unknown) => setError(errorMessage(err)));
    getProfile()
      .then((profile) => setHandle(profile.handle))
      .catch((err: unknown) => setError(errorMessage(err)));
  }, []);

  async function handleSignOut(): Promise<void> {
    setError(null);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleSetHandle(event: FormEvent): Promise<void> {
    event.preventDefault();
    setHandleError(null);
    const trimmed = handleInput.trim();
    if (!trimmed) return;

    setSubmittingHandle(true);
    try {
      const result = await setProfileHandle({ handle: trimmed });
      setHandle(result.handle);
    } catch (err) {
      setHandleError(errorMessage(err));
    } finally {
      setSubmittingHandle(false);
    }
  }

  /** Applies only once saved: the app remounts in the new language, and a failed save leaves it as it was. */
  async function handleLanguage(locale: Locale): Promise<void> {
    setError(null);
    setSavingLocale(true);
    try {
      await saveAccountLocale(locale);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingLocale(false);
    }
  }

  return (
    <div className={styles.screen}>
      <SettingsHeader
        group="account"
        title={t.title}
        subtitle={t.subtitle}
        actions={
          handle === null ? (
            <Button type="submit" form={HANDLE_FORM_ID} variant="primary" disabled={submittingHandle || !handleInput.trim()}>
              {t.save}
            </Button>
          ) : null
        }
      />
      <FormError message={error} />

      <div className={styles.columns}>
        <div className={styles.column}>
          <NumberedCard head="plain" title={t.dataTitle} badge={<Badge label={t.readOnly} />}>
            {user ? (
              <>
                <ReadOnlyField label={t.name} value={user.name} />
                <ReadOnlyField label={t.email} value={user.email} />
              </>
            ) : null}
          </NumberedCard>

          {handle !== undefined ? (
            <NumberedCard head="plain" title={t.handle}>
              {handle !== null ? (
                <ReadOnlyField label={t.handleField} value={handle} mono hint={t.handleFixed(handle)} />
              ) : (
                <form id={HANDLE_FORM_ID} onSubmit={(e) => void handleSetHandle(e)} noValidate>
                  <TextField
                    label={t.handleField}
                    value={handleInput}
                    onChange={setHandleInput}
                    placeholder={t.handlePlaceholder}
                    error={handleError}
                    hint={t.handleHint}
                    mono
                  />
                </form>
              )}
            </NumberedCard>
          ) : null}
        </div>

        <div className={styles.column}>
          <NumberedCard head="lead" title={t.language} badge={<Badge label={t.inUse} on />}>
            <LanguagePicker
              label={t.language}
              layout="list-lg"
              value={getLocale()}
              onChange={(locale) => void handleLanguage(locale)}
              disabled={savingLocale}
            />
            <p className={styles.note}>{t.languageReload}</p>
          </NumberedCard>

          <NumberedCard head="plain" title={t.session}>
            <p className={styles.note}>{t.sessionHint}</p>
            <div>
              <Button type="button" onClick={() => void handleSignOut()}>
                {t.signOut}
              </Button>
            </div>
          </NumberedCard>
        </div>
      </div>
    </div>
  );
}

function Badge({ label, on = false }: { readonly label: string; readonly on?: boolean }): ReactElement {
  return (
    <span className={styles.badge}>
      <span className={on ? `${styles.mark} ${styles.markOn}` : styles.mark} aria-hidden="true" />
      {label}
    </span>
  );
}
