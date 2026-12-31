/**
 * The comments on a conversation's designs (SDD-142, WO-960, canvas `Construir-Lienzo-Comentar.dc.html`): the
 * number its pin carries, who wrote it, where its anchor stands, and the way to the screen it is on. A resolved
 * one stays listed. What a comment says is a person's text: it is shown as text and nothing else.
 */
import type { ReactElement } from 'react';
import type { DesignAnchorState } from '@prdm/contracts';
import { Button } from '../Button/Button';
import styles from './CommentList.module.css';
import { canvasMessages } from '../canvas.messages.js';

export interface CommentItem {
  readonly id: string;
  readonly number: number;
  readonly author: string;
  readonly anchorState: DesignAnchorState;
  readonly body: string;
  readonly path: string;
  readonly resolved: boolean;
}

export interface CommentListProps {
  readonly comments: readonly CommentItem[];
  readonly onGoTo: (id: string) => void;
  readonly onResolve: (id: string) => void;
  /** The one being resolved. */
  readonly pending?: string | null;
}

export function CommentList({ comments, onGoTo, onResolve, pending = null }: CommentListProps): ReactElement {
  const t = canvasMessages();
  return (
    <ol className={styles.list}>
      {comments.map((comment) => (
        <li key={comment.id} className={comment.resolved ? `${styles.item} ${styles.resolved}` : styles.item}>
          <span className={styles.head}>
            <b>
              {comment.number} · {comment.author}
            </b>
            <span className={styles.state}>{comment.resolved ? t.resolved : t.anchorStates[comment.anchorState]}</span>
          </span>
          <span className={styles.body}>{comment.body}</span>
          <Button size="sm" variant="ghost" className={styles.goTo} onClick={() => onGoTo(comment.id)}>
            {t.goTo(comment.path)}
          </Button>
          {comment.resolved ? null : (
            <span className={styles.actions}>
              <Button size="sm" disabled={pending === comment.id} onClick={() => onResolve(comment.id)}>
                {t.resolve}
              </Button>
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
