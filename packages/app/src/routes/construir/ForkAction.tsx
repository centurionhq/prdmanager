/**
 * Forking a conversation (WO-1052, PRD-046 R17, canvas `Construir-Catalogo-Memoria.dc.html`): the button
 * under an agent message, and what the copy says about where it came from.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { forkConstruirConversation, listConstruirConversations } from '../../api/construir.js';
import { ApiClientError } from '../../api/api-client-error.js';
import { errorMessage } from '../../api/error-message.js';
import { Button } from '../../components/index.js';
import { forkedFrom } from '../../components/ConversationList/ConversationList.js';
import styles from './ForkAction.module.css';
import { construirMessages } from './construir.messages.js';

export interface ForkActionProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly onForked: (conversationId: string) => void;
}

function reason(error: unknown): string {
  if (error instanceof ApiClientError && error.status === 429) return construirMessages().forkLimit;
  if (error instanceof ApiClientError && error.status === 409) return construirMessages().forkNothing;
  return errorMessage(error);
}

export function ForkAction({ orgSlug, projectSlug, conversationId, messageId, onForked }: ForkActionProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A copy that arrives after the person went elsewhere stays in their list, without moving them. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  function fork(): void {
    setBusy(true);
    setError(null);
    forkConstruirConversation(orgSlug, projectSlug, conversationId, messageId).then(
      (copy) => {
        if (here.current) onForked(copy.id);
      },
      (refusal: unknown) => {
        setError(construirMessages().forkFailed(reason(refusal)));
        setBusy(false);
      },
    );
  }

  return (
    <div className={styles.fork}>
      <Button size="sm" onClick={fork} disabled={busy}>
        {construirMessages().fork}
      </Button>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface ForkNoticeProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly forkedFromId: string;
  readonly onOpen: (conversationId: string) => void;
}

export function ForkNotice({ orgSlug, projectSlug, forkedFromId, onOpen }: ForkNoticeProps): ReactElement {
  const [origin, setOrigin] = useState(() => forkedFrom([], forkedFromId));

  useEffect(() => {
    let cancelled = false;
    listConstruirConversations(orgSlug, projectSlug).then(
      (list) => {
        if (!cancelled) setOrigin(forkedFrom(list.conversations, forkedFromId));
      },
      // Without the list the notice still says it is a copy.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, forkedFromId]);

  return (
    <div className={styles.notice}>
      <strong>{origin}</strong>
      <p className={styles.lead}>{construirMessages().forkPending}</p>
      <Button size="sm" variant="ghost" onClick={() => onOpen(forkedFromId)}>
        {construirMessages().goToOriginal}
      </Button>
    </div>
  );
}
