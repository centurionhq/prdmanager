/**
 * `/invite/:id#s=<secret>` (SDD-006 §Autenticación, WO-116; re-skinned to the approved canvas per
 * SDD-013 §"Login, TOTP, reseteo, invitación" — `design/centurion-factory/canvas/InviteAccept.dc.html`):
 * the secret lives only in the URL fragment, which browsers never send to the server on navigation and
 * proxies/CDNs never log — read here purely client-side (`window.location.hash`) and sent to the server
 * only inside a POST body, never as part of any URL. A signed-in user whose session email matches the
 * invitation needs only the secret; a new user also supplies their name and a password (SDD-006:
 * "usuario existente ... solo secreto"; "usuario nuevo ... crea el usuario con el email de la
 * invitación"). The canvas's own inviter/org/role preview card needs a GET-invitation-by-id endpoint this
 * client doesn't have yet, so it's left out here — the accept POST body is unaffected either way.
 */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router';
import { acceptInvitation, getSession } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { FormError } from '../components/FormError.js';
import { LanguageBlock } from '../components/LanguagePicker/LanguageBlock.js';
import { useKeptOnLanguageChange } from '../components/LanguagePicker/use-kept-on-language-change.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useFocusOnChange } from '../hooks/use-focus-on-change.js';
import styles from '../styles/auth.module.css';
import { accessMessages } from './access.messages.js';

const MIN_PASSWORD_LENGTH = 12;

function Brand(): ReactElement {
  return <div className={styles.brand}>Centurion Factory</div>;
}

function readSecretFromHash(hash: string): string | null {
  const match = /(?:^|[#&])s=([^&]+)/.exec(hash);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export function InviteAccept(): ReactElement {
  const t = accessMessages();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [secret, setSecret] = useState<string | null | undefined>(undefined);
  const [isSignedIn, setIsSignedIn] = useState<boolean | undefined>(undefined);
  const [name, setName] = useKeptOnLanguageChange(`invite.name:${id}`, '');
  const [password, setPassword] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [changingLanguage, setChangingLanguage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useKeptOnLanguageChange(`invite.accepted:${id}`, false);

  useEffect(() => {
    setSecret(readSecretFromHash(window.location.hash));
    getSession()
      .then((session) => setIsSignedIn(Boolean(session)))
      .catch(() => setIsSignedIn(false));
  }, []);

  const nameValid = isSignedIn ? true : name.trim().length > 0;
  const passwordValid = isSignedIn ? true : password.length >= MIN_PASSWORD_LENGTH;
  // Accepting opens no session: a new account signs in afterwards, on /login.
  const acceptLabel = isSignedIn ? t.invite.accept : t.invite.createAccount;

  const title =
    secret === undefined || isSignedIn === undefined
      ? t.loading
      : !secret
        ? t.invite.invalidLink
        : accepted
          ? t.invite.accepted
          : t.invite.createYours;
  useDocumentTitle(title);
  // See Login.tsx's TotpStep for why focus (not a live region) is the fix here — three of this screen's
  // four states swap the entire form for a message with no other signal that anything changed.
  const headingRef = useFocusOnChange<HTMLHeadingElement>(title);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    setError(null);
    if (!id || !secret || !nameValid || !passwordValid) return;

    setSubmitting(true);
    try {
      await acceptInvitation(id, isSignedIn ? { secret } : { secret, name: name.trim(), password });
      setAccepted(true);
      setTimeout(() => navigate(isSignedIn ? '/' : '/login', { replace: true }), 1500);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (secret === undefined || isSignedIn === undefined) {
    return (
      <div className={styles.page}>
        <p role="status">{t.loading}</p>
      </div>
    );
  }

  if (!secret) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <Brand />
          <div className={styles.statusCard} role="status">
            <h1 className={styles.statusHeading} ref={headingRef} tabIndex={-1}>
              {t.invite.invalidLink}
            </h1>
            <p className={styles.statusBody}>{t.invite.invalidBody}</p>
          </div>
          <LanguageBlock hint={!isSignedIn} />
        </div>
      </div>
    );
  }

  if (accepted) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <Brand />
          <div className={styles.statusCard} role="status">
            <h1 className={styles.statusHeading} ref={headingRef} tabIndex={-1}>
              {t.invite.accepted}
            </h1>
            <p className={styles.statusBody}>{isSignedIn ? t.invite.redirecting : t.invite.created}</p>
          </div>
          <LanguageBlock hint={!isSignedIn} />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={handleSubmit} noValidate>
        <Brand />
        <div className={styles.section}>
          <div className={styles.heading}>
            <h1 className={styles.title}>{t.invite.createYours}</h1>
            <p className={styles.subtitle}>
              {isSignedIn ? t.invite.signedIn : t.invite.emailFixed}
            </p>
          </div>
          {!isSignedIn && (
            <>
              <div className={styles.field}>
                <label htmlFor="invite-name">{t.name}</label>
                <input
                  id="invite-name"
                  name="name"
                  type="text"
                  required
                  value={name}
                  data-touched={touched}
                  aria-describedby={touched && !nameValid ? 'invite-name-hint' : undefined}
                  aria-invalid={touched && !nameValid}
                  onChange={(e) => setName(e.target.value)}
                />
                {touched && !nameValid && (
                  <span id="invite-name-hint" className={styles.hint}>
                    {t.yourNameRequired}
                  </span>
                )}
              </div>
              <div className={styles.field}>
                <label htmlFor="invite-password">{t.password}</label>
                <input
                  id="invite-password"
                  name="password"
                  type="password"
                  required
                  autoComplete="new-password"
                  value={password}
                  data-touched={touched}
                  aria-describedby={touched && !passwordValid ? 'invite-password-hint' : undefined}
                  aria-invalid={touched && !passwordValid}
                  onChange={(e) => setPassword(e.target.value)}
                />
                {touched && !passwordValid && (
                  <span id="invite-password-hint" className={styles.hint}>
                    {t.minLength(MIN_PASSWORD_LENGTH)}
                  </span>
                )}
              </div>
            </>
          )}
          <FormError message={error} />
          <button type="submit" className={styles.primaryButton} disabled={submitting || changingLanguage}>
            {acceptLabel}
          </button>
          <LanguageBlock hint={!isSignedIn} disabled={submitting} onBusyChange={setChangingLanguage} />
        </div>
      </form>
    </div>
  );
}
