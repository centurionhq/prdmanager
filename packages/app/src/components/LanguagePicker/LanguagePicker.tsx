/**
 * The one language selector of the app (SDD-189): sign-in screen, user menu and profile. Buttons rather than radios,
 * as in `OptionPlates`' action mode: choosing applies at once and remounts the app, so arrow keys must not choose.
 */
import type { ReactElement } from 'react';
import type { Locale } from '../../i18n/index.js';
import styles from './LanguagePicker.module.css';

/** Each language is named in itself, so it can be found from any other. */
const LANGUAGES: readonly { readonly value: Locale; readonly name: string; readonly lang: string }[] = [
  { value: 'es', name: 'Español', lang: 'es' },
  { value: 'en', name: 'English', lang: 'en' },
  { value: 'zh', name: '中文', lang: 'zh-Hans' },
];

export interface LanguagePickerProps {
  /** Accessible name of the group. */
  readonly label: string;
  readonly value: Locale;
  readonly onChange: (locale: Locale) => void;
  readonly disabled?: boolean;
}

export function LanguagePicker({ label, value, onChange, disabled }: LanguagePickerProps): ReactElement {
  return (
    <div role="group" aria-label={label} className={styles.group}>
      {LANGUAGES.map((language) => {
        const chosen = language.value === value;
        return (
          <button
            key={language.value}
            type="button"
            className={chosen ? `${styles.option} ${styles.chosen}` : styles.option}
            aria-pressed={chosen}
            disabled={disabled}
            onClick={() => {
              if (!chosen) onChange(language.value);
            }}
          >
            <span className={styles.mark} aria-hidden="true" />
            <span lang={language.lang}>{language.name}</span>
          </button>
        );
      })}
    </div>
  );
}
