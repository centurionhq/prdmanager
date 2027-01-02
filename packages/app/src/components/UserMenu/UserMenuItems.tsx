/**
 * What the user menu offers (SDD-189, canvas `menu.html`): the profile, the language and signing out. It is apart
 * from `UserMenu` because on a phone the project shell shows it inside «Más» instead of in a popup of its own.
 */
import { useState, type ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';
import { signOut } from '../../api/client.js';
import { errorMessage } from '../../api/error-message.js';
import { getLocale, type Locale } from '../../i18n/index.js';
import { saveAccountLocale } from '../../lib/account-locale.js';
import { localizePath } from '../../lib/localized-path.js';
import { FormError } from '../FormError.js';
import { LanguagePicker } from '../LanguagePicker/LanguagePicker.js';
import styles from './UserMenu.module.css';
import { userMenuMessages } from './user-menu.messages.js';

export interface UserMenuItemsProps {
  /** Absent where no organization resolved, so there is no profile screen to go to. */
  readonly profileTo?: string | undefined;
}

export function UserMenuItems({ profileTo }: UserMenuItemsProps): ReactElement {
  const t = userMenuMessages();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const changeLanguage = (locale: Locale): void => void run(() => saveAccountLocale(locale));
  const leave = (): void =>
    void run(async () => {
      await signOut();
      navigate('/login', { replace: true });
    });

  return (
    <div className={styles.items}>
      {profileTo ? (
        <Link to={localizePath(profileTo)} className={styles.item}>
          <span className={styles.name}>{t.profile}</span>
          <span className={styles.hint}>{t.profileHint}</span>
        </Link>
      ) : null}
      <div className={styles.block}>
        <span className={styles.name}>{t.language}</span>
        <span className={styles.hint}>{t.languageHint}</span>
        <LanguagePicker label={t.language} value={getLocale()} onChange={changeLanguage} disabled={busy} />
        <FormError message={error} />
      </div>
      <button type="button" className={styles.item} disabled={busy} onClick={leave}>
        <span className={styles.name}>{t.signOut}</span>
        <span className={styles.hint}>{t.signOutHint}</span>
      </button>
    </div>
  );
}
