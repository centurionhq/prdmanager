/** What the design store refuses, as the answer of a route. */
import { SourcePatchError } from '../design/source-patches.js';
import { DesignStoreError, type DesignStoreErrorCode } from '../design/store.js';
import { ConflictError, LockedElementHttpError, NotFoundError, ValidationError } from '../errors.js';

const CONFLICTS: readonly DesignStoreErrorCode[] = ['version_conflict', 'nothing_to_undo', 'nothing_to_redo'];
const MISSING: readonly DesignStoreErrorCode[] = ['not_found', 'file_not_found', 'revision_not_found'];

export function toDesignHttpError(error: unknown): unknown {
  if (error instanceof SourcePatchError) return new ValidationError(error.message);
  if (!(error instanceof DesignStoreError)) return error;
  if (error.code === 'element_locked') return new LockedElementHttpError(error.message);
  if (CONFLICTS.includes(error.code)) return new ConflictError(error.message);
  return MISSING.includes(error.code) ? new NotFoundError() : new ValidationError(error.message);
}
