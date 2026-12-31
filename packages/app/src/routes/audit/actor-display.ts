/**
 * WO-695 (SDD-088 D4): how the audit table's «Quién» cell names an actor. The server resolves `name`; without it
 * (an older DTO, a deleted actor) the cell shows the `tipo:id`
 * pair with its type translated; the raw pair is the tooltip.
 */
import { actorTypeLabel } from './audit.messages.js';

export interface AuditActor {
  readonly type: string;
  readonly id: string;
  readonly name?: string | null;
}

export function actorDisplay(actor: AuditActor): { text: string; title: string } {
  const title = `${actor.type}:${actor.id}`;
  if (!actor.name) return { text: `${actorTypeLabel(actor.type)}:${actor.id}`, title };
  return { text: actor.type === 'user' ? actor.name : `${actor.name} (${actorTypeLabel(actor.type)})`, title };
}
