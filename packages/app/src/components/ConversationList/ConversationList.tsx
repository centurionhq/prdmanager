/** The person's own earlier conversations, each one a way back into it (WO-915). */
import { useState, type ReactElement } from 'react';
import type { ConstruirConversation } from '@prdm/contracts';
import { formatRelative } from '../../lib/format-relative';
import { Button } from '../Button/Button';
import { IdTag } from '../IdTag/IdTag';
import styles from './ConversationList.module.css';
import { chatMessages } from '../chat.messages.js';

export interface ConversationListProps {
  readonly conversations: readonly ConstruirConversation[];
  readonly onOpen: (conversationId: string) => void;
}

/** Where a fork came from, named by the original when it is still in the list. */
export function forkedFrom(conversations: readonly ConstruirConversation[], forkedFromId: string): string {
  const original = conversations.find((candidate) => candidate.id === forkedFromId);
  return original?.title ? chatMessages().forkedFrom(original.title) : chatMessages().forkedFromOther;
}

/** The server answers most recent first; the rest stay one click away. */
const SHOWN = 5;

export function ConversationList({ conversations, onOpen }: ConversationListProps): ReactElement | null {
  const [all, setAll] = useState(false);
  if (conversations.length === 0) return null;
  const shown = all ? conversations : conversations.slice(0, SHOWN);

  return (
    <section aria-labelledby="construir-conversations" className={styles.wrapper}>
      <h2 id="construir-conversations" className={styles.heading}>
        {chatMessages().yourConversations}
      </h2>
      <ul className={styles.list}>
        {shown.map((conversation) => (
          <li key={conversation.id}>
            <button type="button" className={styles.row} onClick={() => onOpen(conversation.id)}>
              <span className={styles.title}>
                {conversation.title ?? chatMessages().untitled}
                {conversation.forkedFromId ? <span className={styles.origin}>{forkedFrom(conversations, conversation.forkedFromId)}</span> : null}
              </span>
              <span className={styles.meta}>
                {conversation.docId ? <IdTag id={conversation.docId} /> : null}
                <time dateTime={conversation.updatedAt}>{formatRelative(conversation.updatedAt)}</time>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length < conversations.length ? (
        <Button variant="ghost" onClick={() => setAll(true)}>
          {chatMessages().seeAll(conversations.length)}
        </Button>
      ) : null}
    </section>
  );
}
