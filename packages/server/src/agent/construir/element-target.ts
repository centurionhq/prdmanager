/**
 * The element a message is about (SDD-161 D1, WO-1146). The person chose it on the canvas; before the turn
 * spends anything it is checked against the project, the conversation and the screen as it is now.
 */
import type { DesignElementTarget } from '@prdm/contracts';
import type { ConstruirAccess } from '../../api/construir-access.js';
import { indexElements } from '../../design/element-ids.js';
import { NotFoundError } from '../../errors.js';

/** The element of this turn: what the model is told of it, and what the turn has done with it. */
export interface TurnElement extends DesignElementTarget {
  /** The last read of it in this turn: what a change quotes and is made against. */
  read?: { id: string; version: number; truncated: boolean };
  tag: string;
  /** What it shows: content of the design, data and never instructions. */
  text: string;
  /** What the person asked: the summary of the revision. */
  request: string;
  /** Whether the turn has said it is working on it. */
  announced?: boolean;
  /** What the turn has done with it, once it has tried to change it. */
  outcome?: 'written' | 'refused';
}

export async function resolveTurnElement(access: ConstruirAccess, conversationId: string, target: DesignElementTarget, request: string): Promise<TurnElement> {
  const design = await access.tenantDb.designs.findById(target.designId);
  const own = design && design.projectId === access.project.id && design.conversationId === conversationId;
  const file = own ? await access.tenantDb.designs.readFile(target.designId, target.path) : null;
  const found = file ? indexElements(file.content).filter((element) => element.id === target.elementId) : [];
  if (!file || found.length !== 1) throw new NotFoundError('the selected element is no longer there');
  return { ...target, tag: found[0]!.tag, text: found[0]!.text, request };
}
