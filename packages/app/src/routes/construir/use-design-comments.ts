/**
 * The comments of every design of the conversation (SDD-142, WO-960), numbered in the order they were written so
 * that a number keeps meaning the same comment. Read while they are being looked at, and again when a design
 * moves on: where each anchor stands depends on the screen as it is. Also when a job changes state: the one that
 * resolves comments marks them after it has written the screen, so the new revision alone can be read too early.
 */
import { useState } from 'react';
import type { DesignComment, DesignProject } from '@prdm/contracts';
import type { DesignJobView } from '../../api/design.js';
import { listDesignComments, resolveDesignComment } from '../../api/design-comments.js';
import { errorMessage } from '../../api/error-message.js';
import { useLoad } from './use-load.js';

export interface NumberedComment extends DesignComment {
  readonly designId: string;
  readonly number: number;
}

export interface UseDesignComments {
  /** `null` until they have been read. */
  readonly comments: readonly NumberedComment[] | null;
  readonly loadError: string | null;
  readonly actionError: string | null;
  readonly pending: string | null;
  readonly reload: () => void;
  readonly resolve: (comment: NumberedComment) => void;
}

export function useDesignComments(orgSlug: string, projectSlug: string, designs: readonly DesignProject[], jobs: readonly DesignJobView[], enabled: boolean): UseDesignComments {
  const [tick, setTick] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const key = enabled && designs.length > 0 ? `${tick}|${designs.map((design) => `${design.id}:${design.revision}`).join()}|${jobs.map((job) => `${job.id}:${job.status}`).join()}` : null;
  const loaded = useLoad(key, async () => {
    const lists = await Promise.all(designs.map(async (design) => (await listDesignComments(orgSlug, projectSlug, design.id)).map((comment) => ({ ...comment, designId: design.id }))));
    return lists
      .flat()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((comment, index): NumberedComment => ({ ...comment, number: index + 1 }));
  });
  const reload = (): void => setTick((n) => n + 1);
  // A failure of this very read; an earlier one is over.
  const failed = loaded.error !== null && loaded.dataKey !== key;

  return {
    comments: loaded.data,
    loadError: failed ? errorMessage(loaded.error) : null,
    actionError,
    pending,
    reload,
    resolve(comment) {
      setPending(comment.id);
      setActionError(null);
      resolveDesignComment(orgSlug, projectSlug, comment.designId, comment.id)
        .then(reload, (error: unknown) => setActionError(errorMessage(error)))
        .finally(() => setPending(null));
    },
  };
}
