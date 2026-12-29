/** How much of one kind of slow work an organization has open at once; past it the request is refused. */
import { RateLimitedError } from '../errors.js';

export function createOrgSlots(max: number, message: string): <T>(orgId: string, work: () => Promise<T>) => Promise<T> {
  const running = new Map<string, number>();
  return async (orgId, work) => {
    const open = running.get(orgId) ?? 0;
    if (open >= max) throw new RateLimitedError(message);
    running.set(orgId, open + 1);
    try {
      return await work();
    } finally {
      const left = running.get(orgId)! - 1;
      if (left > 0) running.set(orgId, left);
      else running.delete(orgId);
    }
  };
}
