/**
 * What associating did, with its way back (canvas `Construir-Entrega.dc.html`, state 02). Shown while the design
 * is still where the card put it; it is not kept with the conversation.
 */
import { useState, type ReactElement } from 'react';
import { errorMessage } from '../../../api/error-message.js';
import { linkDesignDocument } from '../../../api/design.js';
import { Button } from '../../../components/Button/Button.js';
import { sectionName } from '../../../lib/section-name.js';
import styles from './delivery.module.css';
import { deliveryMessages } from './delivery.messages.js';

export interface Linked {
  readonly designId: string;
  readonly title: string;
  readonly docId: string;
  readonly sectionAnchor: string | null;
  /** Where it was before. */
  readonly previous: { readonly docId: string | null; readonly sectionAnchor: string | null };
}

export function LinkedNote({ orgSlug, projectSlug, linked, onUndone }: { readonly orgSlug: string; readonly projectSlug: string; readonly linked: Linked; readonly onUndone: () => void }): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = deliveryMessages();
  const section = linked.sectionAnchor ? sectionName(linked.sectionAnchor) : null;
  async function undo(): Promise<void> {
    setBusy(true);
    try {
      await linkDesignDocument(orgSlug, projectSlug, linked.designId, linked.previous);
      onUndone();
    } catch (refusal: unknown) {
      setError(errorMessage(refusal));
      setBusy(false);
    }
  }
  return (
    <div className={styles.note}>
      <p role="status">{t.linked(linked.title, linked.docId, section)}</p>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void undo()}>
        {t.undo}
      </Button>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
