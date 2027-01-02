/**
 * `/login` (SDD-006 §Dashboard shell, WO-116; re-skinned to the approved canvas per SDD-013
 * §"Login, TOTP, reseteo, invitación" — `design/centurion-factory/canvas/Login.dc.html`) with the
 * minimal TOTP challenge step (WO-120: `/admin` is unusable without it — superadmins have TOTP enrolled
 * per SDD-006 §Autenticación/WO-102). Flow: `POST /api/auth/sign-in/email` either signs the caller
 * straight in, or (an account with 2FA enrolled) replies `{twoFactorRedirect: true}` alongside a pending
 * session cookie the browser already stored (`credentials: 'include'`) — this screen then swaps to a
 * one-time-code form that posts to `/api/auth/two-factor/verify-totp` using that same cookie.
 *
 * FB-008: no SSO button — the canvas's own SSO-first mode is out of scope here, so this screen renders
 * only its "isPassword" section, direct to email + password.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { createAccessRequest, signInWithPassword, verifyTotpCode } from '../api/client.js';
import { loginDestinationFromNext, type LoginDestination } from '../api/request.js';
import { errorMessage } from '../api/error-message.js';
import { FormError } from '../components/FormError.js';
import { LanguagePicker } from '../components/LanguagePicker/LanguagePicker.js';
import { LanguageBlock } from '../components/LanguagePicker/LanguageBlock.js';
import { useKeptOnLanguageChange } from '../components/LanguagePicker/use-kept-on-language-change.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useFocusOnChange } from '../hooks/use-focus-on-change.js';
import { useIsSignedIn } from '../hooks/use-is-signed-in.js';
import { getLocale } from '../i18n/index.js';
import { applyAccountLocale, chooseBrowserLocale } from '../lib/account-locale.js';
import styles from '../styles/auth.module.css';
import entry from './Login.module.css';
import { accessMessages } from './access.messages.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The server accepts `ACCESS_REQUEST_MESSAGE_MAX_LENGTH` (2000); the cap here is 1000 by product decision (P6).
const REQUEST_MESSAGE_MAX_LENGTH = 1000;
const REQUEST_NAME_MAX_LENGTH = 120;

function destinationCopy(destination: LoginDestination | null): { title: string; subtitle: string } {
  const t = accessMessages().login;
  if (!destination) {
    return { title: t.enterYourOrg, subtitle: t.enterToSee };
  }
  const { orgSlug, projSlug } = destination;
  return {
    title: t.enterOrg(orgSlug),
    subtitle: projSlug ? t.enteringProject(projSlug, orgSlug) : t.enteringOrg(orgSlug),
  };
}

type Step = { kind: 'credentials' } | { kind: 'totp' } | { kind: 'request' } | { kind: 'request-sent' };

function documentTitle(kind: Step['kind']): string {
  const t = accessMessages().login;
  return { credentials: t.title, totp: t.totpTitle, request: t.requestTitle, 'request-sent': t.sentTitle }[kind];
}

export function Login(): ReactElement {
  const t = accessMessages();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const destination = loginDestinationFromNext(searchParams.get('next'));
  const copy = destinationCopy(destination);
  const [step, setStep] = useKeptOnLanguageChange<Step>('login.step', { kind: 'credentials' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestEmail, setRequestEmail] = useKeptOnLanguageChange('login.request.email', '');
  const [requestName, setRequestName] = useKeptOnLanguageChange('login.request.name', '');
  const [requestMessage, setRequestMessage] = useKeptOnLanguageChange('login.request.message', '');
  const [requestTouched, setRequestTouched] = useState(false);
  const [requestSubmitting, setRequestSubmitting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const emailValid = EMAIL_PATTERN.test(email);
  const credentialsValid = emailValid && password.length > 0;

  async function handleCredentialsSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    setError(null);
    if (!credentialsValid) return;

    setSubmitting(true);
    try {
      const result = await signInWithPassword(email, password);
      if (result.twoFactorRedirect) {
        setStep({ kind: 'totp' });
        return;
      }
      navigate('/', { replace: true });
      void applyAccountLocale();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTotpSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    if (code.trim().length === 0) return;

    setSubmitting(true);
    try {
      await verifyTotpCode(code.trim());
      navigate('/', { replace: true });
      void applyAccountLocale();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRequestSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setRequestTouched(true);
    setRequestError(null);
    if (!destination || !EMAIL_PATTERN.test(requestEmail)) return;

    const name = requestName.trim();
    const message = requestMessage.trim();
    setRequestSubmitting(true);
    try {
      await createAccessRequest(destination.orgSlug, { email: requestEmail, ...(name ? { name } : {}), ...(message ? { message } : {}) });
      setStep({ kind: 'request-sent' });
    } catch (err) {
      setRequestError(errorMessage(err));
    } finally {
      setRequestSubmitting(false);
    }
  }

  useDocumentTitle(documentTitle(step.kind));

  if (destination && step.kind === 'request') {
    return (
      <RequestStep
        orgSlug={destination.orgSlug}
        email={requestEmail}
        name={requestName}
        message={requestMessage}
        emailInvalid={requestTouched && !EMAIL_PATTERN.test(requestEmail)}
        error={requestError}
        submitting={requestSubmitting}
        onEmailChange={setRequestEmail}
        onNameChange={setRequestName}
        onMessageChange={setRequestMessage}
        onSubmit={handleRequestSubmit}
        onBack={() => setStep({ kind: 'credentials' })}
      />
    );
  }

  if (destination && step.kind === 'request-sent') {
    return <RequestSentStep orgSlug={destination.orgSlug} onBack={() => setStep({ kind: 'credentials' })} />;
  }

  if (step.kind === 'totp') {
    return <TotpStep code={code} onCodeChange={setCode} onSubmit={handleTotpSubmit} error={error} submitting={submitting} />;
  }

  return (
    <div className={styles.page}>
      <div className={entry.card}>
        <div className={entry.main}>
          <div className={entry.brand}>
            <span className={entry.mark} aria-hidden="true" />
            Centurion Factory
          </div>
          <div className={styles.heading}>
            <h1 className={styles.title}>{copy.title}</h1>
            <p className={entry.lede}>{copy.subtitle}</p>
          </div>
          <form className={styles.section} onSubmit={handleCredentialsSubmit} noValidate>
          <div className={styles.field}>
            <label htmlFor="login-email">{t.email}</label>
            <input
              id="login-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              data-touched={touched}
              aria-describedby={touched && !emailValid ? 'login-email-hint' : undefined}
              aria-invalid={touched && !emailValid}
              onChange={(e) => setEmail(e.target.value)}
            />
            {touched && !emailValid && (
              <span id="login-email-hint" className={styles.hint}>
                {t.emailInvalid}
              </span>
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor="login-password">{t.password}</label>
            <input
              id="login-password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              data-touched={touched}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <FormError message={error} />
          <button type="submit" className={styles.primaryButton} disabled={submitting}>
            {t.login.submit}
          </button>
          </form>
          <Link to="/reset-password" className={styles.link}>
            {t.login.forgot}
          </Link>
          {destination ? (
            <div className={styles.accessBlock}>
              <div className={styles.accessLabel}>{t.login.noAccess}</div>
              <p className={styles.hint}>{t.login.askAdmins(destination.orgSlug)}</p>
              <button type="button" className={styles.secondaryButton} onClick={() => setStep({ kind: 'request' })}>
                {t.login.requestAccessTo(destination.orgSlug)}
              </button>
            </div>
          ) : null}
          <footer className={entry.note}>{t.login.inviteOnly}</footer>
        </div>
        <aside className={entry.side} aria-labelledby="login-language">
          <h2 id="login-language" className={entry.sideTitle}>
            <span className={entry.sideMark} aria-hidden="true" />
            {t.login.appLanguage}
          </h2>
          <LanguagePicker label={t.login.appLanguage} layout="list" value={getLocale()} onChange={chooseBrowserLocale} />
          <p className={entry.note}>{t.login.languageHint}</p>
        </aside>
      </div>
    </div>
  );
}

interface TotpStepProps {
  code: string;
  onCodeChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  error: string | null;
  submitting: boolean;
}

function TotpStep({ code, onCodeChange, onSubmit, error, submitting }: TotpStepProps): ReactElement {
  const t = accessMessages();
  const [changingLanguage, setChangingLanguage] = useState(false);
  const signedIn = useIsSignedIn();
  // Moves focus to this step's own heading so a screen-reader user is told the form changed instead of
  // silently landing in a code input with no context (Phase 3 UI/a11y review, HIGH finding).
  const headingRef = useFocusOnChange<HTMLHeadingElement>('totp');
  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={onSubmit} noValidate>
        <div className={styles.brand}>Centurion Factory</div>
        <div className={styles.section}>
          <div className={styles.heading}>
            <h1 className={styles.title} ref={headingRef} tabIndex={-1}>
              {t.login.totpTitle}
            </h1>
            <p className={styles.subtitle}>{t.login.totpHint}</p>
          </div>
          <div className={styles.field}>
            <label htmlFor="totp-code">{t.login.code}</label>
            <input
              id="totp-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => onCodeChange(e.target.value)}
            />
          </div>
          <FormError message={error} />
          <button type="submit" className={styles.primaryButton} disabled={submitting || changingLanguage}>
            {t.login.verify}
          </button>
          <LanguageBlock hint={!signedIn} disabled={submitting} onBusyChange={setChangingLanguage} />
        </div>
      </form>
    </div>
  );
}

interface RequestStepProps {
  orgSlug: string;
  email: string;
  name: string;
  message: string;
  emailInvalid: boolean;
  error: string | null;
  submitting: boolean;
  onEmailChange: (value: string) => void;
  onNameChange: (value: string) => void;
  onMessageChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onBack: () => void;
}

function RequestStep(props: RequestStepProps): ReactElement {
  const t = accessMessages();
  const [changingLanguage, setChangingLanguage] = useState(false);
  const signedIn = useIsSignedIn();
  const { orgSlug, email, name, message, emailInvalid, error, submitting } = props;
  const headingRef = useFocusOnChange<HTMLHeadingElement>('request');
  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={props.onSubmit} noValidate>
        <div className={styles.brand}>Centurion Factory</div>
        <div className={styles.section}>
          <button type="button" className={styles.linkButton} onClick={props.onBack}>
            {t.login.back}
          </button>
          <div className={styles.heading}>
            <h1 className={styles.title} ref={headingRef} tabIndex={-1}>
              {t.login.requestHeading(orgSlug)}
            </h1>
            <p className={styles.subtitle}>{t.login.requestHint}</p>
          </div>
          <div className={styles.field}>
            <label htmlFor="login-request-email">{t.email}</label>
            <input
              id="login-request-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              aria-describedby={emailInvalid ? 'login-request-email-hint' : undefined}
              aria-invalid={emailInvalid}
              onChange={(e) => props.onEmailChange(e.target.value)}
            />
            {emailInvalid && (
              <span id="login-request-email-hint" className={styles.hint}>
                {t.emailInvalid}
              </span>
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor="login-request-name">{t.login.optionalName}</label>
            <input
              id="login-request-name"
              name="name"
              type="text"
              autoComplete="name"
              maxLength={REQUEST_NAME_MAX_LENGTH}
              value={name}
              onChange={(e) => props.onNameChange(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="login-request-message">{t.login.optionalMessage}</label>
            <textarea
              id="login-request-message"
              name="message"
              className={styles.textarea}
              maxLength={REQUEST_MESSAGE_MAX_LENGTH}
              aria-describedby="login-request-message-hint"
              value={message}
              onChange={(e) => props.onMessageChange(e.target.value)}
            />
            <span id="login-request-message-hint" className={styles.hint}>
              {t.login.messageHint}
            </span>
            <span className={styles.counter}>
              {message.length}/{REQUEST_MESSAGE_MAX_LENGTH}
            </span>
          </div>
          <FormError message={error} />
          <button type="submit" className={styles.primaryButton} disabled={submitting || changingLanguage}>
            {t.login.send}
          </button>
          <LanguageBlock hint={!signedIn} disabled={submitting} onBusyChange={setChangingLanguage} />
        </div>
      </form>
    </div>
  );
}

function RequestSentStep({ orgSlug, onBack }: { orgSlug: string; onBack: () => void }): ReactElement {
  const t = accessMessages();
  const signedIn = useIsSignedIn();
  const headingRef = useFocusOnChange<HTMLHeadingElement>('request-sent');
  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={(event) => event.preventDefault()} noValidate>
        <div className={styles.brand}>Centurion Factory</div>
        <div className={styles.section}>
          <h1 className={styles.title} ref={headingRef} tabIndex={-1}>
            {t.login.sentTitle}
          </h1>
          <div className={styles.statusOk} role="status">
            <span>
              <b>{t.login.recorded}</b> {t.login.adminSees(orgSlug)}
            </span>
          </div>
          <p className={styles.subtitle}>{t.login.nothingElse}</p>
          <button type="button" className={styles.secondaryButton} onClick={onBack}>
            {t.backToSignIn}
          </button>
          <LanguageBlock hint={!signedIn} />
        </div>
      </form>
    </div>
  );
}
