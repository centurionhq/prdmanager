/**
 * One Construir conversation: restores it from its id or creates it on the first message, streams each turn
 * into `turnReducer`, answers the pending card and stops a turn on request. Nothing is created until the person
 * writes.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { newTurnId } from '../../lib/turn-id.js';
import type { ConstruirCard, ConstruirCardAnswer, ConstruirDocumentKind, ConstruirEvent, ConstruirJustifyInput, ConstruirTarget } from '@prdm/contracts';
import { answerConstruirCard, createConstruirConversation, getConstruirConversation, getConstruirRequirements, justifyConstruirDocument, sendConstruirMessage, stopConstruirTurn, undoConstruirEdit, type ConstruirConversation } from '../../api/construir.js';
import { ApiClientError } from '../../api/api-client-error.js';
import { errorMessage } from '../../api/error-message.js';
import { answerText } from './card-reading.js';
import { isExchangeCard } from './import/ExchangeCard.js';
import { INITIAL_STATE, turnReducer, type ConstruirState } from './turn-reducer.js';

/** The design system that is open and the names of the attached files. */
export interface MessageExtra {
  readonly designSystemId?: string;
  readonly files?: string[];
}

export interface UseConversation {
  readonly state: ConstruirState;
  readonly conversationId: string | null;
  /** False once `reset` has dropped that conversation, even before the screen is drawn without it. */
  readonly isCurrent: (id: string) => boolean;
  readonly conversation: ConstruirConversation | null;
  /** How many turns have ended: whatever depends on the server reads again when it changes. */
  readonly revision: number;
  readonly restoring: boolean;
  /** The saved conversation could not be read. */
  readonly restoreError: string | null;
  readonly retryRestore: () => void;
  /** `section` is the title of the document section the message is about; `target`, what is chosen on the canvas. */
  readonly send: (text: string, preferredKind: ConstruirDocumentKind | null, section?: string | null, target?: ConstruirTarget, extra?: MessageExtra, before?: (conversationId: string) => Promise<void>) => void;
  readonly answer: (answer: ConstruirCardAnswer) => void;
  readonly stop: () => void;
  /** Sends the last message again, with what went with it. */
  readonly retry: () => void;
  /** Adds to the thread what the person did by hand. */
  note(text: string, status: 'done' | 'skipped'): void;
  readonly undo: (editId: string) => void;
  readonly undoing: boolean;
  readonly undoError: string | null;
  /** Writes what justifies the document, the person's own choice, and reads everything again. */
  readonly justify: (input: ConstruirJustifyInput) => Promise<void>;
  readonly reset: () => void;
}

/** Not `randomUUID`, which only exists in secure contexts. */

/** The API's own message is kept for a rate limit: it is what tells a spent quota from a burst. */
function failureOf(err: unknown): { code: string; message: string } {
  const code = err instanceof ApiClientError ? err.code : 'unknown';
  return { code, message: code === 'rate_limited' && err instanceof Error ? err.message : errorMessage(err) };
}

/** How often, and for how long, a turn whose stream broke is looked for. */
const RECOVERY_POLL_MS = 3_000;
const RECOVERY_ATTEMPTS = 200;

/** Cards whose refusal carries its own reason, worded for the person. */
const saysWhy = (card: ConstruirCard): boolean =>
  isExchangeCard(card) || (card.kind === 'confirm' && (card.action === 'save_preference' || (card.action === 'design_system' && card.change.operation === 'from_source')));

/** `documentRef` is the document the person opened: a conversation started here is about it. */
export function useConversation(orgSlug: string, projectSlug: string, savedId: string | null, documentRef: string | null = null): UseConversation {
  const [state, dispatch] = useReducer(turnReducer, INITIAL_STATE);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<ConstruirConversation | null>(null);
  const [revision, setRevision] = useState(0);
  const [restoring, setRestoring] = useState(savedId !== null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Names the last turn to the server, for «Detener». */
  const turnRef = useRef('');
  /** A stop on its way: the next turn waits for it, or the server still has the last one running. */
  const stopping = useRef<Promise<void> | null>(null);
  const lastSent = useRef<Parameters<typeof send> | null>(null);
  /** Moves on with every turn and every read, so a slow answer never overwrites newer requirements. */
  const requirementsAge = useRef(0);
  /** Counts `reset`: an effect of a screen drawn before the last one must not bring its conversation back. */
  const resets = useRef(0);
  const drawnAfter = resets.current;

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (savedId === null || savedId === idRef.current || drawnAfter !== resets.current) return;
    // Leaving one conversation for another: the turn still running belongs to the one that was left.
    if (idRef.current !== null) {
      abortRef.current?.abort();
      lastSent.current = null;
      setConversation(null);
      setUndoError(null);
      dispatch({ type: 'reset' });
    }
    idRef.current = savedId;
    setConversationId(savedId);
    setRestoring(true);
    setRestoreError(null);
    getConstruirConversation(orgSlug, projectSlug, savedId).then(
      (detail) => {
        if (idRef.current !== savedId) return;
        setConversation(detail.conversation);
        dispatch({ type: 'hydrate', detail });
        setRestoring(false);
        void readRequirements(detail.conversation);
      },
      (err: unknown) => {
        if (idRef.current !== savedId) return;
        setRestoreError(errorMessage(err));
        setRestoring(false);
      },
    );
  }, [orgSlug, projectSlug, savedId, attempt]);

  function retryRestore(): void {
    idRef.current = null;
    setAttempt((n) => n + 1);
  }

  /** What blocks publishing is read again after anything that may have changed the document, so the list is
   * never the one from before an edit or an undo. */
  async function readRequirements({ id, docId }: ConstruirConversation): Promise<void> {
    if (docId === null) return;
    const age = ++requirementsAge.current;
    try {
      const requirements = await getConstruirRequirements(orgSlug, projectSlug, id);
      if (idRef.current === id && requirementsAge.current === age) dispatch({ type: 'event', event: { type: 'requirements', requirements } });
    } catch {
      // What was last known stays on screen.
    }
  }

  /** What a turn may have changed besides what it streamed: the title and the attached document. */
  async function refresh(id: string): Promise<void> {
    try {
      const detail = await getConstruirConversation(orgSlug, projectSlug, id);
      if (idRef.current === id) {
        setConversation(detail.conversation);
        dispatch({ type: 'persisted', messages: detail.messages });
        // A turn stopped after writing never streamed what it wrote.
        dispatch({ type: 'design_edits', edits: detail.designEdits ?? [] });
      }
      await readRequirements(detail.conversation);
    } catch {
      // The turn itself already happened; the next one reads it again.
    }
    setRevision((n) => n + 1);
  }

  /** The server goes on with a turn whose stream broke, and saves it whole when it ends: its last message
   * then says how, which a reload would show. Gives up on one that never says how it ended (the server was killed). */
  async function recover(id: string, controller: AbortController): Promise<void> {
    const superseded = (): boolean => controller.signal.aborted || abortRef.current !== controller || idRef.current !== id;
    for (let attempt = 0; attempt < RECOVERY_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, RECOVERY_POLL_MS));
      if (superseded()) return;
      // The connection may still be down: the next attempt reads again.
      const detail = await getConstruirConversation(orgSlug, projectSlug, id).catch(() => null);
      if (superseded()) return;
      if (detail?.messages.at(-1)?.finishReason) return dispatch({ type: 'hydrate', detail });
    }
    dispatch({ type: 'failed', code: 'turn_lost', message: 'No supimos cómo terminó.' });
  }

  async function run(turn: (signal: AbortSignal, turnId: string) => Promise<void>, onFailure?: () => void): Promise<void> {
    const controller = new AbortController();
    abortRef.current = controller;
    requirementsAge.current += 1;
    const turnId = newTurnId();
    turnRef.current = turnId;
    try {
      if (stopping.current) await stopping.current;
      await turn(controller.signal, turnId);
      if (!controller.signal.aborted) dispatch({ type: 'stream_closed' });
    } catch (err) {
      if (!controller.signal.aborted) {
        const failure = failureOf(err);
        dispatch({ type: 'failed', ...failure });
        // A stream that broke had started: the server took the message, or the card.
        if (failure.code === 'stream_interrupted' && idRef.current !== null) await recover(idRef.current, controller);
        else onFailure?.();
      }
    }
    if (idRef.current !== null) await refresh(idRef.current);
  }

  function send(text: string, preferredKind: ConstruirDocumentKind | null, section?: string | null, target?: ConstruirTarget, extra: MessageExtra = {}, before?: (conversationId: string) => Promise<void>): void {
    lastSent.current = [text, preferredKind, section, target, extra, before];
    dispatch({ type: 'send', text });
    void run(async (signal, turnId) => {
      if (idRef.current === null) {
        const created = await (documentRef === null ? createConstruirConversation(orgSlug, projectSlug) : createConstruirConversation(orgSlug, projectSlug, documentRef));
        if (signal.aborted) return;
        idRef.current = created.id;
        setConversationId(created.id);
      }
      // The files of the message are there before the model is told their names.
      await before?.(idRef.current);
      const input = { message: text, ...(preferredKind ? { preferredKind } : {}), ...(section ? { section: section.slice(0, 200) } : {}), ...(target ? { target } : {}), ...extra };
      await sendConstruirMessage(orgSlug, projectSlug, idRef.current, input, (event) => {
        // What was already on the way when the turn was dropped is not shown.
        if (!signal.aborted) dispatch({ type: 'event', event });
      }, signal, turnId);
    });
  }

  function answer(cardAnswer: ConstruirCardAnswer): void {
    const id = idRef.current;
    const card = state.card;
    if (id === null || card === null || state.busy) return;
    dispatch({ type: 'answered', text: answerText(card, cardAnswer) });
    let consumed = false;
    const reread = async (): Promise<void> => dispatch({ type: 'hydrate', detail: await getConstruirConversation(orgSlug, projectSlug, id) });
    void run(
      async (signal, turnId) => {
        const onEvent = (event: ConstruirEvent): void => {
          if (signal.aborted) return;
          consumed = true;
          dispatch({ type: 'event', event });
        };
        try {
          if ((await answerConstruirCard(orgSlug, projectSlug, id, cardAnswer, onEvent, signal, turnId)) === 'accepted') await reread();
        } catch (err) {
          if (!(err instanceof ApiClientError && err.status === 409)) throw err;
          await reread();
          // A card can also be refused while still pending (an export already queued): then the reason is the news.
          dispatch({ type: 'failed', code: err.code, message: err.message === 'that card is no longer pending' || !saysWhy(card) ? 'Esa tarjeta ya no estaba pendiente. Así quedó la conversación.' : err.message });
        }
      },
      // Refused before streaming anything, so the card was not consumed: put it back to answer it again.
      () => {
        if (!consumed) dispatch({ type: 'unanswered', card });
      },
    );
  }

  function retry(): void {
    if (lastSent.current && !state.busy) send(...lastSent.current);
  }

  /** Stops the turn on the server and then shows what it saved of it. */
  async function halt(id: string, turnId: string, controller: AbortController): Promise<void> {
    const superseded = (): boolean => abortRef.current !== controller || idRef.current !== id;
    try {
      // Not running there: there is nothing of it to read back.
      if (!(await stopConstruirTurn(orgSlug, projectSlug, id, turnId))) return;
      const detail = await getConstruirConversation(orgSlug, projectSlug, id);
      if (superseded()) return;
      dispatch({ type: 'hydrate', detail });
      await refresh(id);
    } catch {
      if (!superseded()) dispatch({ type: 'failed', code: 'stop_failed', message: 'No pudimos detenerlo en el servidor: puede que siga y se guarde.' });
    }
  }

  function stop(): void {
    const controller = abortRef.current;
    controller?.abort();
    dispatch({ type: 'stopped' });
    if (controller && idRef.current !== null) stopping.current = halt(idRef.current, turnRef.current, controller);
  }

  function undo(editId: string): void {
    const id = idRef.current;
    if (id === null || undoing) return;
    setUndoing(true);
    setUndoError(null);
    undoConstruirEdit(orgSlug, projectSlug, id, editId)
      .then(
        async (edit) => {
          if (idRef.current !== id) return;
          dispatch({ type: 'undone', edit });
          await refresh(id);
        },
        (err: unknown) => {
          if (idRef.current !== id) return;
          const changed = err instanceof ApiClientError && err.status === 409;
          setUndoError(`No se pudo deshacer: ${changed ? 'ese texto o el documento cambió desde entonces, así que quedó como está.' : errorMessage(err)}`);
        },
      )
      .finally(() => setUndoing(false));
  }

  async function justify(input: ConstruirJustifyInput): Promise<void> {
    const id = idRef.current;
    if (id === null) return;
    await justifyConstruirDocument(orgSlug, projectSlug, id, input);
    if (idRef.current === id) await refresh(id);
  }

  const isCurrent = useCallback((id: string) => idRef.current === id, []);

  function reset(): void {
    setUndoError(null);
    abortRef.current?.abort();
    idRef.current = null;
    lastSent.current = null;
    resets.current += 1;
    setConversationId(null);
    setConversation(null);
    setRestoring(false);
    setRestoreError(null);
    dispatch({ type: 'reset' });
  }

  const note = (text: string, status: 'done' | 'skipped'): void => dispatch({ type: 'note', text, status });

  return { note, state, conversationId, isCurrent, conversation, revision, restoring, restoreError, retryRestore, send, answer, stop, retry, undo, undoing, undoError, justify, reset };
}
