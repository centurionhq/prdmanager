/**
 * The language selector of the screens that have no user menu (PRD-056): sign-in steps, password reset, invitation,
 * admin, not found and load errors. Saved in the account with a session, else in this browser.
 */
import { useState, type ReactElement } from 'react';
import { getLocale, type Locale } from '../../i18n/index.js';
import { chooseLocale } from '../../lib/account-locale.js';
import { accessMessages } from '../../routes/access.messages.js';
import styles from './LanguageBlock.module.css';
import { LanguagePicker } from './LanguagePicker.js';

export interface LanguageBlockProps {
  /** Says the choice stays in this browser: for screens seen without a session. */
  readonly hint?: boolean;
  /** While the screen is sending something, whose answer a remount would lose. */
  readonly disabled?: boolean;
}

export function LanguageBlock({ hint = false, disabled = false }: LanguageBlockProps): ReactElement {
  const t = accessMessages().login;
  const [busy, setBusy] = useState(false);

  async function choose(locale: Locale): Promise<void> {
    setBusy(true);
    try {
      await chooseLocale(locale);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.block}>
      <div className={styles.label}>{t.appLanguage}</div>
      <LanguagePicker label={t.appLanguage} value={getLocale()} onChange={(locale) => void choose(locale)} disabled={busy || disabled} />
      {hint ? <p className={styles.hint}>{t.languageHint}</p> : null}
    </div>
  );
}
