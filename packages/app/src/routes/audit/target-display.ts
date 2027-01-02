/**
 * How an audit entry's target reads. A readable id (`WO-001`, a tool name) is shown as it is; an opaque one
 * (a UUID or a commit sha) is shortened, with the kind of thing the action is about in front of it. The whole
 * value goes in the tooltip.
 */
import { targetMessages } from './target.messages.js';

type TargetKind = keyof ReturnType<typeof targetMessages>;

/** What the server records as the target of each family of actions. The first matching prefix wins. */
const KIND_BY_ACTION_PREFIX: readonly (readonly [string, TargetKind])[] = [
  ['organization.invitation.', 'invitation'],
  ['organization.access_request.', 'accessRequest'],
  ['organization.member.', 'person'],
  ['project.member.', 'person'],
  ['project.', 'project'],
  ['token.', 'token'],
  ['design_system.', 'designSystem'],
  ['design.', 'design'],
  ['connector.', 'connector'],
  ['catalog.', 'catalogEntry'],
  ['preference.', 'preference'],
  ['document.', 'document'],
  ['collab.', 'document'],
  ['code_report.', 'commit'],
];

const OPAQUE_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,64})$/i;
const SHORT_ID_LENGTH = 8;

export function targetDisplay(action: string, target: string): { readonly text: string; readonly title?: string } {
  if (!OPAQUE_ID.test(target)) return { text: target };
  const short = `${target.slice(0, SHORT_ID_LENGTH)}…`;
  const kind = KIND_BY_ACTION_PREFIX.find(([prefix]) => action.startsWith(prefix))?.[1];
  return { text: kind ? `${targetMessages()[kind]} ${short}` : short, title: target };
}
