/**
 * What a turn says about the element it changes (SDD-161, WO-1150): that it is working on it, what changed,
 * and how it ended. The changes are read back from the transcript, so reopening a conversation has them.
 */
import { construirDesignEditSchema, type ConstruirDesignEdit, type ConstruirDesignProgress, type ConstruirEvent, type ConstruirFinishReason } from '@prdm/contracts';
import type { AgentMessageRecord } from '@prdm/db';
import type { TurnElement } from './element-target.js';

export const EDIT_DESIGN_ELEMENT_TOOL = 'edit_design_element';

/** What `edit_design_element` answers, read as data: it has been through the database. */
function editFrom(result: unknown): ConstruirDesignEdit | null {
  const { designId, path, elementId, revision, version, summary, changes } = (result ?? {}) as Record<string, unknown>;
  const edit = { designId, revision, screens: [path], variables: [], literals: [], element: { path, elementId, version, summary, changes } };
  const parsed = construirDesignEditSchema.safeParse(edit);
  return parsed.success ? parsed.data : null;
}

export function designEditEvent(result: unknown): ConstruirEvent | null {
  const edit = editFrom(result);
  return edit && { type: 'design_edit', edit };
}

/** A tool message is the result fenced as data: its third line is the JSON, with `<` and `>` as escapes. */
function resultOf(content: string): unknown {
  try {
    return JSON.parse(content.split('\n')[2] ?? '');
  } catch {
    return null;
  }
}

export function persistedDesignEdits(messages: readonly AgentMessageRecord[]): ConstruirDesignEdit[] {
  return messages
    .filter((message) => message.role === 'tool' && message.toolName === EDIT_DESIGN_ELEMENT_TOOL && message.toolOk === true)
    .flatMap((message) => editFrom(resultOf(message.content)) ?? []);
}

/** How it ended. A change already written stays written, however the turn stopped. */
export function designProgressStatus(outcome: TurnElement['outcome'], finishReason: ConstruirFinishReason): ConstruirDesignProgress['status'] {
  if (outcome === 'written') return 'done';
  if (finishReason === 'aborted') return 'stopped';
  if (outcome === 'refused') return 'failed';
  return finishReason === 'stop' || finishReason === 'awaiting_user' ? 'done' : 'failed';
}

export function designProgressEvent(element: TurnElement, status: ConstruirDesignProgress['status']): ConstruirEvent {
  return { type: 'design_progress', designId: element.designId, status, screens: [element.path], elementId: element.elementId };
}
