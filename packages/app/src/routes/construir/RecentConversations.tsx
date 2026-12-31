/** Reads the person's conversations for the empty screen. Not having them never blocks starting a new one. */
import { useEffect, useState, type ReactElement } from 'react';
import type { ConstruirConversation } from '@prdm/contracts';
import { listConstruirConversations } from '../../api/construir.js';
import { Button, ConversationList } from '../../components/index.js';
import styles from './RecentConversations.module.css';
import { construirMessages } from './construir.messages.js';

export interface RecentConversationsProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly onOpen: (conversationId: string) => void;
}

export function RecentConversations({ orgSlug, projectSlug, onOpen }: RecentConversationsProps): ReactElement | null {
  const [conversations, setConversations] = useState<readonly ConstruirConversation[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    listConstruirConversations(orgSlug, projectSlug).then(
      (list) => {
        if (!cancelled) setConversations(list.conversations);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, attempt]);

  if (failed) {
    return (
      <p role="status" className={styles.failed}>
        {construirMessages().conversationsFailed}
        <Button variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          {construirMessages().retry}
        </Button>
      </p>
    );
  }
  return <ConversationList conversations={conversations} onOpen={onOpen} />;
}
