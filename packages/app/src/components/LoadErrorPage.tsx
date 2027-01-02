import type { ReactElement } from 'react';
import styles from '../styles/forms.module.css';
import { FormError } from './FormError.js';
import { LanguageBlock } from './LanguagePicker/LanguageBlock.js';

/** A screen that could not load: the error, and the language, since there is no menu to change it from. */
export function LoadErrorPage({ message }: { message: string }): ReactElement {
  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <FormError message={message} />
        <LanguageBlock />
      </div>
    </div>
  );
}
