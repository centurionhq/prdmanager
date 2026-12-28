import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import type { ConstruirFinishReason } from '@prdm/contracts';
import type { ActivityItem, ConstruirState, ThreadItem } from '../../routes/construir/turn-reducer';
import { Button } from '../Button/Button';
import { MarkdownPreview } from '../MarkdownPreview';
import styles from './ChatThread.module.css';

export interface ChatThreadProps {
  readonly items: ConstruirState['items'];
  readonly busy: boolean;
  readonly elapsedMs: number;
  readonly reasoningChars: number;
  readonly finishReason: ConstruirState['finishReason'];
  readonly error: ConstruirState['error'];
  /** Offered under a turn that did not end normally. */
  readonly onContinue?: () => void;
  /** The plan and the pending card: part of the conversation, after its last message. */
  readonly children?: ReactNode;
}

interface ToolCopy {
  readonly running: string;
  readonly done: string;
  readonly infinitive: string;
}

const TOOL_COPY: Readonly<Record<string, ToolCopy>> = {
  propose_draft: { running: 'Proponiendo un borrador', done: 'Propuso un borrador', infinitive: 'proponer el borrador' },
  ask_user: { running: 'Preparando preguntas', done: 'Te hizo preguntas', infinitive: 'preguntar' },
  set_plan: { running: 'Armando el plan', done: 'Actualizó el plan', infinitive: 'armar el plan' },
  edit_draft: { running: 'Editando el documento', done: 'Editó el documento', infinitive: 'editar el documento' },
  list_approved_initiatives: { running: 'Revisando los casos aprobados', done: 'Revisó los casos de negocio aprobados', infinitive: 'revisar los casos aprobados' },
  search_evidence: { running: 'Buscando evidencia', done: 'Buscó evidencia', infinitive: 'buscar evidencia' },
  propose_feedback: { running: 'Preparando un comentario', done: 'Propuso registrar un comentario', infinitive: 'proponer el comentario' },
  propose_design: { running: 'Preparando un diseño', done: 'Propuso generar un diseño', infinitive: 'proponer el diseño' },
  check_requirements: { running: 'Revisando qué falta para publicar', done: 'Revisó qué falta para publicar', infinitive: 'revisar qué falta' },
};

function activityText({ toolName, status }: ActivityItem): string {
  const copy = TOOL_COPY[toolName];
  if (status === 'running') return copy?.running ?? toolName;
  if (status === 'failed') return `No se pudo: ${copy?.infinitive ?? toolName}`;
  if (status === 'skipped') return `${copy?.done ?? toolName} (no se ejecutó)`;
  return copy?.done ?? toolName;
}

function currentActivity({ items, reasoningChars }: ChatThreadProps): string {
  const running = [...items].reverse().find((item): item is ActivityItem => item.kind === 'activity' && item.status === 'running');
  if (running) return activityText(running);
  if (items.at(-1)?.kind === 'agent') return 'Escribiendo la respuesta';
  return reasoningChars > 0 ? 'Pensando' : 'Esperando al modelo';
}

function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

interface Ending {
  readonly title: string;
  readonly body: string;
  readonly action?: string;
}

const SAVED = 'Lo que alcanzó a escribir está guardado.';

const ENDINGS: Partial<Record<ConstruirFinishReason, Ending>> = {
  token_budget_exceeded: { title: 'El agente se quedó sin presupuesto en este turno', body: `${SAVED} Podés pedirle que siga.`, action: 'Seguir' },
  max_iterations: { title: 'El agente llegó al límite de pasos de este turno', body: `${SAVED} Podés pedirle que siga.`, action: 'Seguir' },
  truncated: { title: 'La respuesta quedó cortada', body: `Alcanzó el largo máximo. ${SAVED}`, action: 'Seguir' },
  aborted: { title: 'Lo detuviste', body: SAVED, action: 'Seguir desde acá' },
  error: { title: 'El turno se interrumpió', body: SAVED, action: 'Reintentar' },
};

export function isQuotaExhausted(error: ConstruirState['error']): boolean {
  return error?.code === 'rate_limited' && error.message.includes('token budget');
}

function errorEnding(error: NonNullable<ConstruirState['error']>): Ending {
  if (isQuotaExhausted(error)) {
    return { title: 'Se agotó el cupo de chat de hoy', body: 'Se renueva mañana. La conversación y el borrador quedan guardados, y podés seguir escribiendo a mano.' };
  }
  if (error.code === 'transcript_not_saved') {
    return { title: 'No se pudo guardar este turno', body: 'Lo que ves de este turno puede no estar cuando vuelvas a abrir la conversación. Lo que el agente escribió en el documento sí quedó.' };
  }
  if (error.code === 'rate_limited') return { title: 'Demasiados mensajes seguidos', body: 'Esperá un momento y volvé a intentar.' };
  return { title: 'El turno se interrumpió', body: error.message };
}

function Item({ item }: { readonly item: ThreadItem }): ReactElement {
  if (item.kind === 'activity') {
    return (
      <p className={styles.activity} data-status={item.status}>
        <span className={styles.mark} aria-hidden="true" />
        <span>{activityText(item)}</span>
        {item.errorCode ? <code className={styles.code}>{item.errorCode}</code> : null}
      </p>
    );
  }
  if (item.kind === 'user') {
    return (
      <div className={styles.user}>
        <span className={styles.srOnly}>Vos: </span>
        {item.text}
      </div>
    );
  }
  return (
    <div className={styles.agent}>
      <span className={styles.author}>Agente</span>
      <MarkdownPreview body={item.text} />
    </div>
  );
}

/** How close to the end still counts as following the conversation. */
const FOLLOW_MARGIN_PX = 48;

/** A conversation with the agent: messages, what it is doing, and how the turn ended. */
export function ChatThread(props: ChatThreadProps): ReactElement {
  const { items, busy, elapsedMs, finishReason, error, onContinue, children } = props;
  const logRef = useRef<HTMLDivElement | null>(null);
  const ending = busy ? undefined : error ? errorEnding(error) : finishReason ? ENDINGS[finishReason] : undefined;

  const followRef = useRef(true);
  const lastUserId = [...items].reverse().find((item) => item.kind === 'user')?.id;

  useEffect(() => {
    followRef.current = true;
  }, [lastUserId]);

  useEffect(() => {
    const log = logRef.current;
    if (log && followRef.current) log.scrollTop = log.scrollHeight;
  }, [items, busy, children]);

  function handleScroll(): void {
    const log = logRef.current;
    if (log) followRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < FOLLOW_MARGIN_PX;
  }

  return (
    <div ref={logRef} onScroll={handleScroll} role="log" aria-live="polite" aria-label="Conversación" tabIndex={0} className={styles.log}>
      {items.map((item) => (
        <Item key={item.id} item={item} />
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
