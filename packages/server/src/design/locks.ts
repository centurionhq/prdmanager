/**
 * Who locks and unlocks (SDD-163, WO-1171). Only the session routes use this module: nothing the agent is
 * given can reach it. Both run on the design's locked row, so a write in flight and a lock never cross.
 */
import { DESIGN_LOCKS_MAX, type DesignLockTarget } from '@prdm/contracts';
import { createTenantDb, type DesignLockWithAuthor } from '@prdm/db';
import type { Pool } from 'pg';
import { indexElements } from './element-ids.js';
import { DesignStoreError } from './store.js';

export interface DesignLocks {
  lock(designId: string, target: DesignLockTarget, lockedBy: string): Promise<DesignLockWithAuthor>;
  unlock(designId: string, target: DesignLockTarget): Promise<void>;
}

const isIn = ({ path, elementId }: DesignLockTarget) => (lock: DesignLockTarget) => lock.path === path && lock.elementId === elementId;

export function createDesignLocks(pool: Pool, orgId: string): DesignLocks {
  const designs = createTenantDb(pool).forOrg(orgId).designs;
  return {
    async lock(designId, target, lockedBy) {
      const made = await designs.withLockedDesign(designId, async (design) => {
        const file = await design.readFile(target.path);
        if (!file || !indexElements(file.content).some((element) => element.id === target.elementId)) {
          throw new DesignStoreError('file_not_found', `no element "${target.elementId}" in ${target.path}`);
        }
        const locks = await design.listLocks();
        const existing = locks.find(isIn(target));
        if (existing) return existing;
        if (locks.length >= DESIGN_LOCKS_MAX) throw new DesignStoreError('edit_rejected', `a design holds at most ${DESIGN_LOCKS_MAX} locks`);
        await design.addLock({ ...target, lockedBy });
        return (await design.listLocks()).find(isIn(target))!;
      });
      if (!made) throw new DesignStoreError('not_found', 'no such design');
      return made;
    },
    async unlock(designId, target) {
      const removed = await designs.withLockedDesign(designId, (design) => design.removeLock(target.path, target.elementId));
      if (!removed) throw new DesignStoreError('file_not_found', `"${target.elementId}" is not locked in ${target.path}`);
    },
  };
}
