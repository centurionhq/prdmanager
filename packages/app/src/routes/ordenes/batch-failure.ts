/**
 * WO-1387 (FB-293): why one item of a batch failed, in the current locale. The batch answers with the server's
 * English message and no code, so the known messages of `@prdm/core`'s lifecycle are recognised by shape; any
 * other one gets a generic text.
 */
import { ordenesMessages } from './ordenes.messages.js';

const WRONG_STATUS = /^cannot (claim|archive) \S+: status is (\w+),/;

export function batchFailureReason(error: string | undefined): string {
  const { batchFailure: reasons, status: statuses } = ordenesMessages();
  if (error === undefined) return reasons.noReason;

  const [, action, status] = WRONG_STATUS.exec(error) ?? [];
  if (status !== undefined) {
    const label = Object.hasOwn(statuses, status) ? statuses[status as keyof typeof statuses] : statuses.unknown;
    return action === 'claim' ? reasons.cannotClaim(label) : reasons.cannotArchive(label);
  }
  if (/^work order \S+ not found$/.test(error)) return reasons.notFound;
  if (/ is not a work order$|^invalid work order id:/.test(error)) return reasons.notWorkOrder;
  if (error.startsWith('invalid assignee:')) return reasons.invalidAssignee;
  return reasons.unknown;
}
