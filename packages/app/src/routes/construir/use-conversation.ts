/**
 * One Construir conversation: creates it on the first message, streams each turn into `turnReducer` and
 * stops it on request. Nothing is created until the person writes.
 */
import { useEffect, useReducer, useRef, useState } from 'react';
import type { ConstruirDocumentKind } from '@prdm/contracts';
import { createConstruirConversation, sendConstruirMessage } from '../../api/construir.js';
import { ApiClientError } from '../../api/api-client-error.js';
import { errorMessage } from '../../api/error-message.js';
import { INITIAL_STATE, turnReducer, type ConstruirState } from './turn-reducer.js';

export interface UseConversation {
  readonly state: ConstruirState;
  readonly conversationId: string | null;
  readonly send: (text: string, preferredKind: ConstruirDocumentKind | null) => void;
  readonly stop: () => void;
  readonly reset: () => void;
}

/** The API's own message is kept for a rate limit: it is what tells a spent quota from a burst. */
function failureOf(err: unknown): { code: string; message: string } {
  const code = err instanceof ApiClientError ? err.code : 'unknown';
  return { code, message: code === 'rate_limited' && err instanceof Error ? err.message : errorMessage(err) };
}

export function useConversation(orgSlug: string, projectSlug: string): UseConversation {
  const [state, dispatch] = useReducer(turnReducer, INITIAL_STATE);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function run(turn: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await turn(controller.signal);
      if (!controller.signal.aborted) dispatch({ type: 'stream_closed' });
    } catch (err) {
      if (!controller.signal.aborted) dispatch({ type: 'failed', ...failureOf(err) });
    }
  }

  function send(text: string, preferredKind: ConstruirDocumentKind | null): void {
    dispatch({ type: 'send', text });
    void run(async (signal) => {
      if (idRef.current === null) {
        const created = await createConstruirConversation(orgSlug, projectSlug);
        if (signal.aborted) return;
        idRef.current = created.id;
        setConversationId(created.id);
      }
      const input = preferredKind ? { message: text, preferredKind } : { message: text };
      await sendConstruirMessage(orgSlug, projectSlug, idRef.current, input, (event) => dispatch({ type: 'event', event }), signal);
    });
  }

  function stop(): void {
    abortRef.current?.abort();
    dispatch({ type: 'stopped' });
  }

  function reset(): void {
    abortRef.current?.abort();
    idRef.current = null;
    setConversationId(null);
    dispatch({ type: 'reset' });
  }

  return { state, conversationId, send, stop, reset };
}
