import { Fragment, memo, useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import type { ConstruirFinishReason, ConstruirToolName } from '@prdm/contracts';
import type { ActivityItem, ConstruirState, NoteItem, ThreadItem } from '../../routes/construir/turn-reducer';
import { Button } from '../Button/Button';
import { MarkdownPreview } from '../MarkdownPreview';
import styles from './ChatThread.module.css';
import { chatMessages } from '../chat.messages.js';
import { formatNumber } from '../../i18n/format.js';

export interface ChatThreadProps {
  readonly items: ConstruirState['items'];
  readonly busy: boolean;
  readonly elapsedMs: number;
  readonly reasoningChars: number;
  readonly finishReason: ConstruirState['finishReason'];
  readonly error: ConstruirState['error'];
  /** Offered under a turn that did not end normally. */
  readonly onContinue?: () => void;
  /** What goes under one of the agent's saved messages, once the turn is over. */
  readonly afterMessage?: (messageId: string) => ReactNode;
  /** The plan and the pending card: part of the conversation, after its last message. */
  readonly children?: ReactNode;
}

type NotRun = (infinitive: string) => string;

/** Calls that never ran: the whole of what there is to say, with no code next to it. */
function notRunWords(errorCode: string | undefined): NotRun | undefined {
  const words: Readonly<Record<string, NotRun>> = { output_cut: chatMessages().cutBefore, interrupted: chatMessages().interruptedBefore };
  return errorCode !== undefined && Object.hasOwn(words, errorCode) ? words[errorCode] : undefined;
}

function activityText({ toolName, status, errorCode }: ActivityItem): string {
  const t = chatMessages();
  const tools: Readonly<Partial<Record<string, typeof t.unknownTool>>> = t.tools;
  const copy = tools[toolName] ?? (Object.hasOwn(t.designTools, toolName) ? t.designTools[toolName]! : t.unknownTool);
  if (status === 'running') return copy.running;
  if (status === 'failed') return notRunWords(errorCode)?.(copy.infinitive) ?? t.failedTo(copy.infinitive);
  if (status === 'skipped') return t.notRun(copy.done);
  return copy.done;
}

function failureReason(errorCode: string): ReactElement {
  // A code that says nothing to a person, in words; the others are shown as they come.
  const words = errorCode === 'invalid_arguments' ? chatMessages().badRequest : undefined;
  return words ? <span>({words})</span> : <code className={styles.code}>{errorCode}</code>;
}

function currentActivity({ items, reasoningChars }: ChatThreadProps): string {
  const running = [...items].reverse().find((item): item is ActivityItem => item.kind === 'activity' && item.status === 'running');
  if (running) return activityText(running);
  if (items.at(-1)?.kind === 'agent') return chatMessages().writing;
  return reasoningChars > 0 ? chatMessages().thinking : chatMessages().waiting;
}

function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? chatMessages().seconds(seconds) : chatMessages().minutes(Math.floor(seconds / 60), seconds % 60);
}

interface Ending {
  readonly title: string;
  readonly body: string;
  readonly action?: string;
}

function finishEnding(reason: ConstruirFinishReason): Ending | undefined {
  const t = chatMessages().endings;
  const endings: Partial<Record<ConstruirFinishReason, Ending>> = {
    token_budget_exceeded: { title: t.budget, body: t.savedAskToGoOn, action: t.goOn },
    max_iterations: { title: t.steps, body: t.savedAskToGoOn, action: t.goOn },
    truncated: { title: t.truncated, body: t.maxLength, action: t.goOn },
    truncated_twice: { title: t.truncated, body: t.maxLength, action: t.goOn },
    aborted: { title: t.aborted, body: t.saved, action: t.goOnFromHere },
    interrupted: { title: t.interrupted, body: t.restarted, action: t.goOnFromHere },
    error: { title: t.interrupted, body: t.saved, action: chatMessages().retry },
  };
  return endings[reason];
}

export function isQuotaExhausted(error: ConstruirState['error']): boolean {
  return error?.code === 'rate_limited' && error.message.includes('token budget');
}

function errorEnding(error: NonNullable<ConstruirState['error']>): Ending {
  const t = chatMessages().endings;
  if (isQuotaExhausted(error)) return { title: t.quotaTitle, body: t.quotaBody };
  if (error.code === 'transcript_not_saved') return { title: t.notSavedTitle, body: t.notSavedBody };
  if (error.code === 'stream_interrupted') return { title: t.offlineTitle, body: t.offlineBody };
  if (error.code === 'turn_lost') return { title: t.interrupted, body: t.lostBody(error.message), action: t.goOn };
  if (error.code === 'rate_limited') return { title: t.tooManyTitle, body: t.tooManyBody };
  // Any other code comes with words the screen already chose.
  return { title: t.interrupted, body: error.code === 'llm_error' ? chatMessages().modelFailed(error.message) : error.message };
}

/** A write refused because the screen had moved on, and what came of it in the same turn (state 11). */
function conflicts(items: readonly ThreadItem[]): ReadonlyMap<string, { text: string; status: 'skipped' | 'failed' }> {
  const found = new Map<string, { text: string; status: 'skipped' | 'failed' }>();
  let turn: ActivityItem[] = [];
  const close = (): void => {
    turn.forEach((item, at) => {
      if (item.errorCode !== 'version_conflict') return;
      const again = turn.slice(0, at).some((before) => before.toolName === item.toolName && before.errorCode === 'version_conflict');
      if (again) found.set(item.id, { text: chatMessages().gaveUp, status: 'failed' });
      else if (turn.slice(at + 1).some((after) => after.toolName === item.toolName)) found.set(item.id, { text: chatMessages().retried, status: 'skipped' });
    });
    turn = [];
  };
  for (const item of items) {
    if (item.kind === 'user') close();
    else if (item.kind === 'activity' && Object.hasOwn(chatMessages().designTools, item.toolName)) turn.push(item);
  }
  close();
  return found;
}

/** Memoised: the screen redraws on every poll and token, and only what changed is drawn again (WO-1245). */
const Item = memo(function Item({ item, conflict }: { readonly item: ThreadItem; readonly conflict?: { text: string; status: 'skipped' | 'failed' } }): ReactElement {
  if (item.kind === 'note' || conflict) {
    const said = conflict ?? (item as NoteItem);
    return (
      <p className={styles.activity} data-status={said.status}>
        <span className={styles.mark} aria-hidden="true" />
        <span>{said.text}</span>
      </p>
    );
  }
  if (item.kind === 'spent') {
    return <p className={styles.spent}>{chatMessages().spent(formatNumber(item.turn), formatNumber(item.total))}</p>;
  }
  if (item.kind === 'activity') {
    return (
      <p className={styles.activity} data-status={item.status}>
        <span className={styles.mark} aria-hidden="true" />
        <span>{activityText(item)}</span>
        {item.errorCode && !notRunWords(item.errorCode) ? failureReason(item.errorCode) : null}
      </p>
    );
  }
  if (item.kind === 'user') {
    return (
      <div className={styles.user}>
        <span className={styles.srOnly}>{chatMessages().you}: </span>
        {item.text}
      </div>
    );
  }
  return (
    <div className={styles.agent}>
      <span className={styles.author}>{chatMessages().agent}</span>
      <MarkdownPreview body={item.text} />
    </div>
  );
});

/** How close to the end still counts as following the conversation. */
const FOLLOW_MARGIN_PX = 48;

/** A conversation with the agent: messages, what it is doing, and how the turn ended. */
export function ChatThread(props: ChatThreadProps): ReactElement {
  const { items, busy, elapsedMs, finishReason, error, onContinue, afterMessage, children } = props;
  const logRef = useRef<HTMLDivElement | null>(null);
  const ending = busy ? undefined : error ? errorEnding(error) : finishReason ? finishEnding(finishReason) : undefined;

  const followRef = useRef(true);
  /** Where the thread was the last time it was looked at. */
  const lastTopRef = useRef(0);
  const lastUserId = [...items].reverse().find((item) => item.kind === 'user')?.id;

  useEffect(() => {
    followRef.current = true;
  }, [lastUserId]);

  useEffect(() => {
    const log = logRef.current;
    if (!log || !followRef.current) return;
    log.scrollTop = log.scrollHeight;
    lastTopRef.current = log.scrollTop;
  }, [items, busy, children]);

  function handleScroll(): void {
    const log = logRef.current;
    if (!log) return;
    // Only going up is leaving. An event of its own scroll that arrives after a card grew the thread, or the
    // browser holding its place while what is above is drawn again, is not the person.
    if (log.scrollHeight - log.scrollTop - log.clientHeight < FOLLOW_MARGIN_PX) followRef.current = true;
    else if (log.scrollTop < lastTopRef.current) followRef.current = false;
    lastTopRef.current = log.scrollTop;
  }

  const refused = conflicts(items);

  return (
    <div ref={logRef} onScroll={handleScroll} role="log" aria-live="polite" aria-label={chatMessages().conversation} tabIndex={0} className={styles.log}>
      {items.map((item) => (
        <Fragment key={item.id}>
          <Item item={item} conflict={refused.get(item.id)} />
          {/* A `local-` id is a message the server has not named yet. */}
          {afterMessage && !busy && item.kind === 'agent' && !item.id.startsWith('local-') ? afterMessage(item.id) : null}
        </Fragment>
      ))}
      {children}
      {busy ? (
        <p role="status" className={styles.working}>
          <span>{currentActivity(props)}</span>
          {elapsedMs > 0 ? <span className={styles.elapsed}>{formatElapsed(elapsedMs)}</span> : null}
        </p>
      ) : null}
      {ending ? (
        <div role="alert" className={styles.ending}>
          <strong>{ending.title}</strong>
          <span>{ending.body}</span>
          {ending.action && onContinue ? (
            <div>
              <Button size="sm" onClick={onContinue}>
                {ending.action}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
