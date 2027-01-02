/**
 * The state of one Construir conversation as a pure function of what the person did and what the server
 * streamed (WO-909). A saved conversation restores into the same shape a live turn builds.
 */
import type {
  ConstruirCard,
  ConstruirConversationDetail,
  ConstruirDesignEdit,
  ConstruirDocumentEdit,
  ConstruirEvent, DesignApprovalCompare,
  ConstruirFinishReason,
  ConstruirMessage,
  ConstruirPlan,
  ConstruirRequirements,
  DesignSystemView,
} from '@prdm/contracts';
import { readableMessages } from './card-reading.js';
import { edited, interrupted, progressed, withEdits, type DesignWork } from './design-work.js';

export type ActivityStatus = 'running' | 'done' | 'failed' | 'skipped';

export interface ActivityItem {
  readonly kind: 'activity';
  readonly id: string;
  readonly toolName: string;
  readonly status: ActivityStatus;
  readonly errorCode?: string;
}

/** What the person changed by hand on the canvas: said in the thread while the conversation is open. */
export interface NoteItem {
  readonly kind: 'note';
  readonly id: string;
  readonly text: string;
  /** How its mark is drawn: `done` in green, `skipped` in grey. */
  readonly status: 'done' | 'skipped';
}

/** What the turn above spent, and the conversation up to there (SDD-192 E12). */
export interface SpentItem {
  readonly kind: 'spent';
  readonly id: string;
  readonly turn: number;
  readonly total: number;
}

export type ThreadItem = { readonly kind: 'user' | 'agent'; readonly id: string; readonly text: string } | ActivityItem | NoteItem | SpentItem;

export type DesignCopy = Omit<Extract<ConstruirEvent, { type: 'design_copy' }>, 'type'>;

export interface ConstruirState {
  readonly items: readonly ThreadItem[];
  readonly busy: boolean;
  readonly plan: ConstruirPlan | null;
  readonly card: ConstruirCard | null;
  readonly requirements: ConstruirRequirements | null;
  readonly edits: readonly ConstruirDocumentEdit[];
  /** The changes the agent has made to the designs, oldest first. */
  readonly designEdits: readonly ConstruirDesignEdit[];
  /** The last copy of a design confirmed here (WO-963). */
  readonly copy?: DesignCopy;
  readonly designWork: DesignWork | null;
  readonly finishReason: ConstruirFinishReason | null;
  readonly error: { readonly code: string; readonly message: string } | null;
  /** Both as the server reports them, never a client-side stopwatch. */
  readonly elapsedMs: number;
  readonly reasoningChars: number;
  /** Tokens the turn under way has spent, and the conversation before it. */
  readonly turnTokens: number;
  readonly totalTokens: number;
  /** The agent message still receiving tokens. */
  readonly openMessageId: string | null;
  readonly sequence: number;
  /** What the conversation last asked the «Design system» tab to show; `at` tells one request from the next. */
  readonly systemView: { readonly view: DesignSystemView; readonly at: number } | null;
  /** The earlier version the agent last asked the canvas to show. */
  readonly version: VersionRequest | null;
  /** The comparison with the approved version the agent last asked for (SDD-168). */
  readonly approval: { readonly comparison: DesignApprovalCompare; readonly at: number } | null;
  /** The deck the agent last asked to present. */
  readonly present: { readonly designId: string; readonly at: number } | null;
  /** When the agent last asked for the drawing surface; `at` tells one request from the next. */
  readonly sketch: { readonly at: number } | null;
  /** The layers the agent last asked the canvas to show. */
  readonly layers: LayersRequest | null;
}

export interface VersionRequest {
  readonly designId: string;
  readonly path: string;
  readonly revision: number;
  readonly compare: boolean;
  /** It is the approved version: read only, with the colors of that day. */
  readonly approved?: true;
  readonly at: number;
}

export interface LayersRequest {
  readonly designId: string;
  readonly path: string;
  readonly elementId: string | null;
  readonly at: number;
}

export type ConstruirAction =
  | { type: 'hydrate'; detail: ConstruirConversationDetail }
  | { type: 'send'; text: string }
  | { type: 'note'; text: string; status: NoteItem['status'] }
  | { type: 'answered'; text: string }
  | { type: 'unanswered'; card: ConstruirCard }
  | { type: 'event'; event: ConstruirEvent }
  | { type: 'stream_closed' }
  | { type: 'stopped' }
  | { type: 'failed'; code: string; message: string }
  | { type: 'undone'; edit: ConstruirDocumentEdit }
  | { type: 'persisted'; messages: readonly ConstruirMessage[] }
  | { type: 'design_edits'; edits: readonly ConstruirDesignEdit[] }
  | { type: 'reset' };

export const INITIAL_STATE: ConstruirState = {
  items: [],
  busy: false,
  plan: null,
  card: null,
  requirements: null,
  edits: [],
  designEdits: [],
  designWork: null,
  finishReason: null,
  error: null,
  elapsedMs: 0,
  reasoningChars: 0,
  turnTokens: 0,
  totalTokens: 0,
  openMessageId: null,
  sequence: 0,
  systemView: null,
  layers: null,
  sketch: null,
  present: null,
  version: null,
  approval: null,
};

const NEW_TURN = { busy: true, finishReason: null, error: null, elapsedMs: 0, reasoningChars: 0, openMessageId: null, card: null, designWork: null, turnTokens: 0 } as const;

/** Closes the count of a turn under its last item; a turn that called no model says nothing. */
function counted(state: ConstruirState): ConstruirState {
  if (state.turnTokens === 0) return state;
  const sequence = state.sequence + 1;
  const total = state.totalTokens + state.turnTokens;
  const item: SpentItem = { kind: 'spent', id: `local-${sequence}`, turn: state.turnTokens, total };
  return { ...state, sequence, items: [...state.items, item], turnTokens: 0, totalTokens: total };
}

/** The saved thread, with the count under each turn that spent something. */
function restored(messages: readonly ConstruirMessage[]): Pick<ConstruirState, 'items' | 'totalTokens'> {
  const items: ThreadItem[] = [];
  let turn = 0;
  let total = 0;
  const close = (): void => {
    if (turn === 0) return;
    total += turn;
    items.push({ kind: 'spent', id: `spent-${items.length}`, turn, total });
    turn = 0;
  };
  // Counted over every message: some of them are not shown.
  const shown = new Map(readableMessages(messages).map((message) => [message.id, message]));
  for (const message of messages) {
    if (message.role === 'user') close();
    turn += message.totalTokens ?? 0;
    const readable = shown.get(message.id);
    const item = readable ? toItem(readable) : null;
    if (item) items.push(item);
  }
  close();
  return { items, totalTokens: total };
}

/** The loop's own word for a call that never ran. A saved result comes fenced as data: its JSON is the line that
 * opens an object. */
function neverRan(result: string): string | undefined {
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? '';
  return /^\{"error":"(output_cut|interrupted)"/.exec(json)?.[1];
}

function errorCodeOf(resultJson: string): string | undefined {
  const notRun = neverRan(resultJson);
  if (notRun) return notRun;
  try {
    const code = (JSON.parse(resultJson) as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

function toolOutcome(ok: boolean | null, result: string): Pick<ActivityItem, 'status' | 'errorCode'> {
  if (ok !== false) return { status: 'done' };
  // Left behind a card that waits for the person: saved as not done, which is not a failure.
  if (result.split('\n').some((line) => line.startsWith('{"skipped":true'))) return { status: 'skipped' };
  const errorCode = errorCodeOf(result);
  return errorCode === undefined ? { status: 'failed' } : { status: 'failed', errorCode };
}

function settle(items: readonly ThreadItem[]): ThreadItem[] {
  return items.map((item) => (item.kind === 'activity' && item.status === 'running' ? { ...item, status: 'skipped' } : item));
}

function upsert<T extends { id: string }>(list: readonly T[], next: T): T[] {
  return list.some((entry) => entry.id === next.id) ? list.map((entry) => (entry.id === next.id ? next : entry)) : [...list, next];
}

function appendToken(state: ConstruirState, text: string): ConstruirState {
  if (state.openMessageId !== null) {
    const items = state.items.map((item) => (item.kind === 'agent' && item.id === state.openMessageId ? { ...item, text: item.text + text } : item));
    return { ...state, items };
  }
  const sequence = state.sequence + 1;
  const id = `local-${sequence}`;
  return { ...state, sequence, openMessageId: id, items: [...state.items, { kind: 'agent', id, text }] };
}

function applyEvent(state: ConstruirState, event: ConstruirEvent): ConstruirState {
  switch (event.type) {
    case 'message_start':
      return { ...state, busy: true, openMessageId: null };
    case 'token':
      return appendToken(state, event.text);
    case 'tool_call':
      return { ...state, openMessageId: null, items: [...state.items, { kind: 'activity', id: event.toolCall.id, toolName: event.toolCall.name, status: 'running' }] };
    case 'tool_result': {
      const outcome: Pick<ActivityItem, 'status' | 'errorCode'> = event.skipped ? { status: 'skipped' } : toolOutcome(event.ok, event.resultJson);
      return { ...state, items: state.items.map((item) => (item.kind === 'activity' && item.id === event.toolCall.id ? { ...item, ...outcome } : item)) };
    }
    case 'usage':
      return { ...state, turnTokens: state.turnTokens + event.totalTokens };
    case 'reasoning':
      return { ...state, reasoningChars: state.reasoningChars + event.chars };
    case 'heartbeat':
      return { ...state, elapsedMs: event.elapsedMs };
    case 'error':
      return { ...state, error: { code: event.code, message: event.message } };
    case 'done':
      return counted({ ...state, busy: false, openMessageId: null, finishReason: event.finishReason, items: settle(state.items) });
    case 'plan':
      return { ...state, plan: event.plan };
    case 'card':
      return { ...state, card: event.card };
    case 'requirements':
      return { ...state, requirements: event.requirements };
    case 'document_edit':
      return { ...state, edits: upsert(state.edits, event.edit) };
    case 'design_progress':
      return { ...state, designWork: progressed(state.designWork, event) };
    case 'design_copy':
      return { ...state, copy: { designId: event.designId, title: event.title, sourceTitle: event.sourceTitle, version: event.version } };
    case 'design_edit':
      return { ...state, designEdits: withEdits(state.designEdits, [event.edit]), designWork: edited(event.edit) };
    case 'design_version':
      return { ...state, version: { designId: event.designId, path: event.path, revision: event.revision, compare: event.compare, ...(event.approved && { approved: true as const }), at: (state.version?.at ?? 0) + 1 } };
    case 'design_sketch':
      return { ...state, sketch: { at: (state.sketch?.at ?? 0) + 1 } };
    case 'design_approval_compare': {
      const { type: _type, ...comparison } = event;
      return { ...state, approval: { comparison, at: (state.approval?.at ?? 0) + 1 } };
    }
    case 'design_present':
      return { ...state, present: { designId: event.designId, at: (state.present?.at ?? 0) + 1 } };
    case 'design_layers':
      return { ...state, layers: { designId: event.designId, path: event.path, elementId: event.elementId, at: (state.layers?.at ?? 0) + 1 } };
    case 'design_system':
      return { ...state, systemView: { view: event.view, at: (state.systemView?.at ?? 0) + 1 } };
  }
}

/** Gives the messages streamed in this session the ids they were saved with. They are matched from the end
 * by their text, which nothing else in the thread shares with them. */
function named(items: readonly ThreadItem[], messages: readonly ConstruirMessage[]): ThreadItem[] {
  const shown = new Set(items.map((item) => item.id));
  const saved = messages.filter((message) => message.role === 'assistant' && message.content !== '' && !shown.has(message.id));
  const result = [...items];
  for (let at = result.length - 1; at >= 0; at -= 1) {
    const item = result[at]!;
    if (item.kind !== 'agent' || !item.id.startsWith('local-')) continue;
    const match = saved.findLastIndex((message) => message.content === item.text);
    if (match >= 0) result[at] = { ...item, id: saved.splice(match, 1)[0]!.id };
  }
  return result;
}

function toItem(message: ConstruirMessage): ThreadItem | null {
  if (message.role === 'tool') {
    return { kind: 'activity', id: message.id, toolName: message.toolName ?? '', ...toolOutcome(message.toolOk, message.content) };
  }
  if (message.content === '') return null;
  return { kind: message.role === 'user' ? 'user' : 'agent', id: message.id, text: message.content };
}

export function turnReducer(state: ConstruirState, action: ConstruirAction): ConstruirState {
  switch (action.type) {
    case 'hydrate':
      return {
        ...INITIAL_STATE,
        ...restored(action.detail.messages),
        plan: action.detail.plan,
        card: action.detail.card,
        edits: action.detail.edits ?? [],
        designEdits: action.detail.designEdits ?? [],
        finishReason: action.detail.messages.at(-1)?.finishReason ?? null,
      };
    case 'send':
    case 'answered': {
      const sequence = state.sequence + 1;
      return { ...state, ...NEW_TURN, sequence, items: [...state.items, { kind: 'user', id: `local-${sequence}`, text: action.text }] };
    }
    case 'note': {
      const sequence = state.sequence + 1;
      return { ...state, sequence, openMessageId: null, items: [...state.items, { kind: 'note', id: `local-${sequence}`, text: action.text, status: action.status }] };
    }
    // Refused before the server took it: the last bubble was never a message.
    case 'unanswered':
      return { ...state, items: state.items.filter((item) => item.id !== `local-${state.sequence}`), card: action.card };
    case 'event':
      return applyEvent(state, action.event);
    case 'stream_closed':
      return state.busy ? counted({ ...state, busy: false, openMessageId: null, finishReason: 'error', items: settle(state.items), designWork: interrupted(state.designWork, 'failed') }) : state;
    case 'stopped':
      return counted({ ...state, busy: false, openMessageId: null, finishReason: 'aborted', items: settle(state.items), designWork: interrupted(state.designWork, 'stopped') });
    case 'failed':
      return counted({ ...state, busy: false, openMessageId: null, error: { code: action.code, message: action.message }, items: settle(state.items), designWork: interrupted(state.designWork, 'failed') });
    case 'undone':
      // The requirements were read over text that is no longer there.
      return { ...state, edits: upsert(state.edits, action.edit), requirements: null };
    case 'persisted':
      return { ...state, items: named(state.items, action.messages) };
    case 'design_edits':
      return { ...state, designEdits: withEdits(state.designEdits, action.edits) };
    case 'reset':
      return INITIAL_STATE;
  }
}
