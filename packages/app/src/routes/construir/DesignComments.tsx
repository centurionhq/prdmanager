/**
 * The column of the «Comentar» mode (SDD-142 F3-14, WO-960): every comment of every screen, open ones counted,
 * each with the way to its screen.
 */
import type { ReactElement } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { Button } from '../../components/Button/Button.js';
import { CommentList } from '../../components/CommentList/CommentList.js';
import { Inspector } from '../../components/Inspector/Inspector.js';
import { Skeleton } from '../../components/Skeleton/Skeleton.js';
import type { NumberedComment, UseDesignComments } from './use-design-comments.js';
import { designMessages } from './design.messages.js';

export interface DesignCommentsProps {
  readonly state: UseDesignComments;
  readonly designs: readonly DesignProject[];
  readonly onGoTo: (comment: NumberedComment) => void;
  readonly onClose: () => void;
}

export function DesignComments({ state, designs, onGoTo, onClose }: DesignCommentsProps): ReactElement {
  const { comments, loadError, actionError, pending, reload, resolve } = state;
  const open = comments?.filter((comment) => comment.status === 'open').length;
  const t = designMessages();
  const find = (id: string): NumberedComment => comments!.find((comment) => comment.id === id)!;
  // With more than one design, a screen's name does not say which one.
  const pathOf = (comment: NumberedComment): string =>
    designs.length > 1 ? t.commentPathIn(comment.path, designs.find((design) => design.id === comment.designId)?.title ?? '') : comment.path;

  return (
    <Inspector title={open === undefined ? t.comments : t.commentsCount(open)} label={t.comments} onClose={onClose}>
      {loadError !== null ? (
        <p role="alert">
          {t.commentsFailed(loadError)}{' '}
          <Button size="sm" variant="ghost" onClick={reload}>
            {t.reload}
          </Button>
        </p>
      ) : null}
      {actionError !== null ? <p role="alert">{actionError}</p> : null}
      {comments === null ? (
        loadError === null ? (
          <Skeleton rows={3} />
        ) : null
      ) : comments.length === 0 ? (
        <p>{t.noComments}</p>
      ) : (
        <CommentList
          comments={comments.map((comment) => ({ id: comment.id, number: comment.number, author: comment.authorName, anchorState: comment.anchorState, body: comment.body, path: pathOf(comment), resolved: comment.status === 'resolved' }))}
          pending={pending}
          onGoTo={(id) => onGoTo(find(id))}
          onResolve={(id) => resolve(find(id))}
        />
      )}
    </Inspector>
  );
}
