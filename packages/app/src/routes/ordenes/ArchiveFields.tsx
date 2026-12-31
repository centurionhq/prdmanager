/** Category and reason of a cancellation (WO-838), shared by the single and the batch dialogs. */
import { ARCHIVE_CATEGORIES, type ArchiveCategory, type ArchiveWorkOrderInput } from '@prdm/contracts';
import { useId, type ChangeEvent, type ReactElement } from 'react';
import { SelectField, type SelectOption } from '../../components/index.js';
import styles from './ArchiveOrderModal.module.css';
import { ordenesMessages } from './ordenes.messages.js';

/** Mirrors `archiveWorkOrderInputSchema`'s own cap, so the client never sends a body the server rejects. */
const REASON_MAX_LENGTH = 2000;

function categoryOptions(): readonly SelectOption[] {
  const { chooseCategory, categories } = ordenesMessages().archive;
  return [{ value: '', label: chooseCategory }, ...ARCHIVE_CATEGORIES.map((category) => ({ value: category, label: categories[category] }))];
}

export interface ArchiveDraft {
  readonly category: ArchiveCategory | '';
  readonly reason: string;
}

export const EMPTY_ARCHIVE_DRAFT: ArchiveDraft = { category: '', reason: '' };

/** `null` while the draft cannot be submitted. */
export function toArchiveInput({ category, reason }: ArchiveDraft): ArchiveWorkOrderInput | null {
  const trimmed = reason.trim();
  return category !== '' && trimmed.length > 0 ? { category, reason: trimmed } : null;
}

export interface ArchiveFieldsProps {
  readonly draft: ArchiveDraft;
  readonly onChange: (draft: ArchiveDraft) => void;
}

export function ArchiveFields({ draft, onChange }: ArchiveFieldsProps): ReactElement {
  const reasonId = useId();
  const t = ordenesMessages().archive;

  return (
    <div className={styles.fields}>
      <SelectField
        label={t.category}
        value={draft.category}
        options={categoryOptions()}
        onChange={(value) => onChange({ ...draft, category: value as ArchiveDraft['category'] })}
      />
      <div className={styles.field}>
        <label htmlFor={reasonId} className={styles.label}>
          {t.reason}
        </label>
        <textarea
          id={reasonId}
          name="reason"
          required
          className={styles.textarea}
          value={draft.reason}
          maxLength={REASON_MAX_LENGTH}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => onChange({ ...draft, reason: event.target.value })}
        />
      </div>
    </div>
  );
}
