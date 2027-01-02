/**
 * `/reset-password` (SDD-006 §Dashboard shell, WO-116; re-skinned to the approved canvas per SDD-013
 * §"Login, TOTP, reseteo, invitación" — `design/centurion-factory/canvas/ResetPassword.dc.html`): the
 * request step (email only) and the completion step (new password), picked purely by whether `?token=`
 * is present in the URL — the emailed link lands here with that query param once better-auth's own
 * `GET /api/auth/reset-password/:token` redirect validates it (see `packages/server/src/auth/allowlist.ts`'s
 * WO-116 addition).
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { Link, useSearchParams } from 'react-router';
import { completePasswordReset, requestPasswordReset } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { FormError } from '../components/FormError.js';
import { LanguageBlock } from '../components/LanguagePicker/LanguageBlock.js';
import { useKeptOnLanguageChange } from '../components/LanguagePicker/use-kept-on-language-change.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useFocusOnChange } from '../hooks/use-focus-on-change.js';
import { useIsSignedIn } from '../hooks/use-is-signed-in.js';
import styles from '../styles/auth.module.css';
import { accessMessages } from './access.messages.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 12;

function Brand(): ReactElement {
  return <div className={styles.brand}>Centurion Factory</div>;
}

function RequestResetForm(): ReactElement {
  const t = accessMessages();
  const [changingLanguage, setChangingLanguage] = useState(false);
  const signedIn = useIsSignedIn();
  const [email, setEmail] = useKeptOnLanguageChange('reset.email', '');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useKeptOnLanguageChange('reset.sent', false);

  const emailValid = EMAIL_PATTERN.test(email);
  useDocumentTitle(sent ? t.reset.linkSent : t.reset.recover);
  // See Login.tsx's TotpStep for why focus (not a live region) is the fix here.
  const confirmationRef = useFocusOnChange<HTMLHeadingElement>(sent);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    setError(null);
    if (!emailValid) return;

    setSubmitting(true);
    try {
      // The dashboard's own `/reset-password` route: the emailed link redirects back here with
      // `?token=...` appended once it validates (never trust the client's origin for anything more than
      // this — better-auth's own originCheck middleware still enforces PRDM_TRUSTED_ORIGINS).
      await requestPasswordReset(email, `${window.location.origin}/reset-password`);
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (sent) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <Brand />
          <div className={styles.statusCard} role="status">
            <h1 className={styles.statusHeading} ref={confirmationRef} tabIndex={-1}>
              {t.reset.linkSent}
            </h1>
            <p className={styles.statusBody}>{t.reset.checkEmail(email)}</p>
          </div>
          <LanguageBlock hint={!signedIn} />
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
            <h1 className={styles.title}>{t.reset.recover}</h1>
            <p className={styles.subtitle}>{t.reset.recoverHint}</p>
          </div>
          <div className={styles.field}>
            <label htmlFor="reset-email">{t.email}</label>
            <input
              id="reset-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              data-touched={touched}
              aria-describedby={touched && !emailValid ? 'reset-email-hint' : undefined}
              aria-invalid={touched && !emailValid}
              onChange={(e) => setEmail(e.target.value)}
            />
            {touched && !emailValid && (
              <span id="reset-email-hint" className={styles.hint}>
                {t.emailInvalid}
              </span>
            )}
          </div>
          <FormError message={error} />
          <button type="submit" className={styles.primaryButton} disabled={submitting || changingLanguage}>
            {t.reset.sendLink}
          </button>
          <div className={styles.actions}>
            <Link to="/login" className={styles.link}>
              {t.backToSignIn}
            </Link>
          </div>
          <LanguageBlock hint={!signedIn} disabled={submitting} onBusyChange={setChangingLanguage} />
        </div>
      </form>
    </div>
  );
}

function CompleteResetForm({ token }: { token: string }): ReactElement {
  const t = accessMessages();
  const [changingLanguage, setChangingLanguage] = useState(false);
  const signedIn = useIsSignedIn();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useKeptOnLanguageChange(`reset.done:${token}`, false);

  const passwordValid = password.length >= MIN_PASSWORD_LENGTH;
  const confirmValid = confirmPassword === password;
  useDocumentTitle(done ? t.reset.updated : t.reset.choose);
  const confirmationRef = useFocusOnChange<HTMLHeadingElement>(done);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    setError(null);
    if (!passwordValid || !confirmValid) return;

    setSubmitting(true);
    try {
      await completePasswordReset(token, password);
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <Brand />
          <div className={styles.statusCard} role="status">
            <h1 className={styles.statusHeading} ref={confirmationRef} tabIndex={-1}>
              {t.reset.updated}
            </h1>
            <p className={styles.statusBody}>{t.reset.canSignIn}</p>
          </div>
          <Link to="/login" className={styles.primaryButton}>
            {t.reset.signIn}
          </Link>
          <LanguageBlock hint={!signedIn} />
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
            <h1 className={styles.title}>{t.reset.choose}</h1>
            <p className={styles.subtitle}>{t.reset.rules(MIN_PASSWORD_LENGTH)}</p>
          </div>
          <div className={styles.field}>
            <label htmlFor="new-password">{t.reset.newPassword}</label>
            <input
              id="new-password"
              name="password"
              type="password"
              required
              autoComplete="new-password"
              value={password}
              data-touched={touched}
              aria-describedby={touched && !passwordValid ? 'new-password-hint' : undefined}
              aria-invalid={touched && !passwordValid}
              onChange={(e) => setPassword(e.target.value)}
            />
            {touched && !passwordValid && (
              <span id="new-password-hint" className={styles.hint}>
                {t.minLength(MIN_PASSWORD_LENGTH)}
              </span>
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor="confirm-password">{t.reset.confirm}</label>
            <input
              id="confirm-password"
              name="confirmPassword"
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              data-touched={touched}
              aria-describedby={touched && !confirmValid ? 'confirm-password-hint' : undefined}
              aria-invalid={touched && !confirmValid}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
            {touched && !confirmValid && (
              <span id="confirm-password-hint" className={styles.hint}>
                {t.reset.mismatch}
              </span>
            )}
          </div>
          <FormError message={error} />
          <button type="submit" className={styles.primaryButton} disabled={submitting || changingLanguage}>
            {t.reset.save}
          </button>
          <LanguageBlock hint={!signedIn} disabled={submitting} onBusyChange={setChangingLanguage} />
        </div>
      </form>
    </div>
  );
}

export function ResetPassword(): ReactElement {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  return token ? <CompleteResetForm token={token} /> : <RequestResetForm />;
}
