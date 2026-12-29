/**
 * What a turn says about the element it changes (SDD-161, WO-1150): that it is working on it, what changed,
 * and how it ended. A turn that only answers a question about it says none of this. The changes are read back
 * from the transcript, so reopening a conversation has them.
 */
import { construirDesignEditSchema, type ConstruirDesignEdit, type ConstruirDesignProgress, type ConstruirEvent, type ConstruirFinishReason } from '@prdm/contracts';
import type { AgentMessageRecord } from '@prdm/db';
import type { AgentToolContext } from '../tools/context.js';
import type { TurnElement } from './element-target.js';

export const EDIT_DESIGN_ELEMENT_TOOL = 'edit_design_element';
export const SET_DESIGN_TOKENS_TOOL = 'set_design_tokens';
export const EDIT_SLIDES_TOOL = 'edit_slides';
export const EDIT_DESIGN_SOURCE_TOOL = 'edit_design_source';

/** What `edit_design_element` answers, read as data: it has been through the database. */
function elementEditFrom(result: unknown): ConstruirDesignEdit | null {
  const { designId, path, elementId, revision, version, summary, changes } = (result ?? {}) as Record<string, unknown>;
  const edit = { designId, revision, screens: [path], variables: [], literals: [], element: { path, elementId, version, summary, changes } };
  const parsed = construirDesignEditSchema.safeParse(edit);
  return parsed.success ? parsed.data : null;
}

/** The same for `set_design_tokens`; one that changed no screen made no revision. */
function tokenEditFrom(result: unknown): ConstruirDesignEdit | null {
  const { designId, revision, screens, variables, literalsNotChanged, screensChanged } = (result ?? {}) as Record<string, unknown>;
  if (screensChanged === 0) return null;
  const parsed = construirDesignEditSchema.safeParse({ designId, revision, screens, variables, literals: literalsNotChanged });
  return parsed.success ? parsed.data : null;
}

/** The same for `edit_slides`; a listing, or a slide moved to where it was, made no revision. */
export function slideEditFrom(result: unknown): ConstruirDesignEdit | null {
  const { designId, revision, changed, action, slide, lostComments } = (result ?? {}) as Record<string, unknown>;
  if (changed !== true) return null;
  const { number, title } = (slide ?? {}) as Record<string, unknown>;
  const parsed = construirDesignEditSchema.safeParse({ designId, revision, screens: ['index.html'], variables: [], literals: [], slides: { action, title, number, lostComments } });
  return parsed.success ? parsed.data : null;
}

/** The same for `edit_design_source`. */
function sourceEditFrom(result: unknown): ConstruirDesignEdit | null {
  const { designId, path, revision, summary } = (result ?? {}) as Record<string, unknown>;
  const parsed = construirDesignEditSchema.safeParse({ designId, revision, screens: [path], variables: [], literals: [], source: { path, summary } });
  return parsed.success ? parsed.data : null;
}

const READERS: Readonly<Record<string, (result: unknown) => ConstruirDesignEdit | null>> = {
  [EDIT_DESIGN_ELEMENT_TOOL]: elementEditFrom,
  [SET_DESIGN_TOKENS_TOOL]: tokenEditFrom,
  [EDIT_SLIDES_TOOL]: slideEditFrom,
  [EDIT_DESIGN_SOURCE_TOOL]: sourceEditFrom,
};

export function designEditEvent(result: unknown, tool: string = EDIT_DESIGN_ELEMENT_TOOL): ConstruirEvent | null {
  const edit = READERS[tool]?.(result);
  return edit ? { type: 'design_edit', edit } : null;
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
    .filter((message) => message.role === 'tool' && message.toolOk === true)
    .flatMap((message) => READERS[message.toolName ?? '']?.(resultOf(message.content)) ?? []);
}

/** How it ended. A change already written stays written, however the turn stopped. */
export function designProgressStatus(outcome: TurnElement['outcome'], finishReason: ConstruirFinishReason): ConstruirDesignProgress['status'] {
  if (outcome === 'written') return 'done';
  if (finishReason === 'aborted' || finishReason === 'interrupted') return 'stopped';
  if (outcome === 'refused') return 'failed';
  return finishReason === 'stop' || finishReason === 'awaiting_user' ? 'done' : 'failed';
}

export function designProgressEvent(element: TurnElement, status: ConstruirDesignProgress['status']): ConstruirEvent {
  return { type: 'design_progress', designId: element.designId, status, screens: [element.path], elementId: element.elementId };
}

/** Said once, when the turn first goes to change the element. */
export function announceElementWork(ctx: Pick<AgentToolContext, 'element' | 'emit'>): void {
  const { element } = ctx;
  if (!element || element.announced) return;
  element.announced = true;
  ctx.emit?.(designProgressEvent(element, 'working'));
}
