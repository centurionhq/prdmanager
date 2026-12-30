import { Fragment, memo, useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import type { ConstruirFinishReason, ConstruirToolName } from '@prdm/contracts';
import type { ActivityItem, ConstruirState, NoteItem, ThreadItem } from '../../routes/construir/turn-reducer';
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
  /** What goes under one of the agent's saved messages, once the turn is over. */
  readonly afterMessage?: (messageId: string) => ReactNode;
  /** The plan and the pending card: part of the conversation, after its last message. */
  readonly children?: ReactNode;
}

interface ToolCopy {
  readonly running: string;
  readonly done: string;
  readonly infinitive: string;
}

const TOOL_COPY: Readonly<Record<ConstruirToolName, ToolCopy>> = {
  get_project_status: { running: 'Revisando el estado del proyecto', done: 'Revisó el estado del proyecto', infinitive: 'revisar el estado del proyecto' },
  get_product_tree: { running: 'Mirando el árbol del producto', done: 'Miró el árbol del producto', infinitive: 'mirar el árbol del producto' },
  read_document: { running: 'Leyendo el documento', done: 'Leyó el documento', infinitive: 'leer el documento' },
  search_project: { running: 'Buscando en el proyecto', done: 'Buscó en el proyecto', infinitive: 'buscar en el proyecto' },
  get_node: { running: 'Abriendo un documento del proyecto', done: 'Abrió un documento del proyecto', infinitive: 'abrir el documento del proyecto' },
  get_feature_branch: { running: 'Revisando lo que cuelga de la iniciativa', done: 'Revisó lo que cuelga de la iniciativa', infinitive: 'revisar lo que cuelga de la iniciativa' },
  get_template: { running: 'Consultando la plantilla', done: 'Consultó la plantilla', infinitive: 'consultar la plantilla' },
  validate_document: { running: 'Validando el documento', done: 'Validó el documento', infinitive: 'validar el documento' },
  propose_draft: { running: 'Proponiendo un borrador', done: 'Propuso un borrador', infinitive: 'proponer el borrador' },
  ask_user: { running: 'Preparando preguntas', done: 'Te hizo preguntas', infinitive: 'preguntar' },
  set_plan: { running: 'Armando el plan', done: 'Actualizó el plan', infinitive: 'armar el plan' },
  edit_draft: { running: 'Editando el documento', done: 'Editó el documento', infinitive: 'editar el documento' },
  list_approved_initiatives: { running: 'Revisando los casos aprobados', done: 'Revisó los casos de negocio aprobados', infinitive: 'revisar los casos aprobados' },
  search_evidence: { running: 'Buscando evidencia', done: 'Buscó evidencia', infinitive: 'buscar evidencia' },
  propose_feedback: { running: 'Preparando un comentario', done: 'Propuso registrar un comentario', infinitive: 'proponer el comentario' },
  propose_design: { running: 'Preparando un diseño', done: 'Propuso generar un diseño', infinitive: 'proponer el diseño' },
  propose_variants: { running: 'Preparando variantes', done: 'Propuso generar variantes', infinitive: 'proponer las variantes' },
  propose_variant_choice: { running: 'Preparando la elección', done: 'Dejó la tarjeta para elegir', infinitive: 'preparar la elección' },
  find_design_systems: { running: 'Mirando los design systems', done: 'Miró los design systems', infinitive: 'mirar los design systems' },
  show_design_system: { running: 'Abriendo el design system', done: 'Lo abrió en el lienzo', infinitive: 'abrir el design system' },
  propose_design_system: { running: 'Preparando una propuesta', done: 'Propuso un cambio de design system', infinitive: 'proponer el cambio de design system' },
  edit_design_system: { running: 'Preparando los cambios', done: 'Propuso cambios al design system', infinitive: 'proponer los cambios' },
  read_attachment: { running: 'Leyendo un adjunto', done: 'Leyó un adjunto', infinitive: 'leer el adjunto' },
  open_sketch: { running: 'Abriendo el boceto', done: 'Abrió el boceto', infinitive: 'abrir el boceto' },
  propose_export: { running: 'Preparando la exportación', done: 'Propuso exportar el diseño', infinitive: 'proponer la exportación' },
  propose_import: { running: 'Preparando la importación', done: 'Propuso importar un diseño', infinitive: 'proponer la importación' },
  propose_duplicate: { running: 'Preparando la copia', done: 'Propuso duplicar un diseño', infinitive: 'proponer la copia' },
  propose_preference: { running: 'Preparando una preferencia', done: 'Propuso recordar una preferencia', infinitive: 'proponer la preferencia' },
  propose_forget_preference: { running: 'Buscando la preferencia', done: 'Propuso borrar una preferencia', infinitive: 'proponer el borrado' },
  propose_own_content: { running: 'Preparando tu contenido', done: 'Lo dejó para confirmar', infinitive: 'preparar tu contenido' },
  check_requirements: { running: 'Revisando qué falta para publicar', done: 'Revisó qué falta para publicar', infinitive: 'revisar qué falta' },
};

/** The tools of a picked element and of a design's shared styles (SDD-161, SDD-162). */
const DESIGN_TOOL_COPY: Readonly<Record<string, ToolCopy>> = {
  propose_design_link: { running: 'Preparando la asociación', done: 'Propuso asociar el diseño', infinitive: 'proponer la asociación' },
  propose_design_unlink: { running: 'Preparando la desasociación', done: 'Propuso desasociar el diseño', infinitive: 'proponer la desasociación' },
  propose_publish: { running: 'Preparando la publicación', done: 'Propuso publicar', infinitive: 'proponer la publicación' },
  propose_design_approval: { running: 'Preparando la aprobación', done: 'Preparó la aprobación', infinitive: 'preparar la aprobación' },
  show_approved_design: { running: 'Buscando la versión aprobada', done: 'Mostró la versión aprobada', infinitive: 'mostrar la versión aprobada' },
  compare_with_approved: { running: 'Comparando con la aprobada', done: 'Comparó con la aprobada', infinitive: 'comparar con la aprobada' },
  read_design_element: { running: 'Leyendo el elemento', done: 'Leyó el elemento', infinitive: 'leer el elemento' },
  edit_design_element: { running: 'Cambiando el elemento', done: 'Cambió el elemento', infinitive: 'cambiar el elemento' },
  list_design_tokens: { running: 'Mirando los estilos del diseño', done: 'Miró los estilos del diseño', infinitive: 'mirar los estilos del diseño' },
  list_design_comments: { running: 'Leyendo los comentarios', done: 'Leyó los comentarios', infinitive: 'leer los comentarios' },
  propose_send_comments: { running: 'Preparando el envío', done: 'Propuso enviar los comentarios', infinitive: 'proponer el envío' },
  show_design_version: { running: 'Buscando la versión', done: 'Mostró las versiones', infinitive: 'mostrar la versión' },
  edit_slides: { running: 'Cambiando las diapositivas', done: 'Cambió las diapositivas', infinitive: 'cambiar las diapositivas' },
  present_deck: { running: 'Abriendo la presentación', done: 'Abrió la vista del orador', infinitive: 'abrir la presentación' },
  show_layers: { running: 'Abriendo las capas', done: 'Abrió las capas', infinitive: 'abrir las capas' },
  edit_design_source: { running: 'Cambiando el código de la pantalla', done: 'Cambió el código de la pantalla', infinitive: 'cambiar el código de la pantalla' },
  set_design_tokens: { running: 'Cambiando los estilos del diseño', done: 'Cambió los estilos del diseño', infinitive: 'cambiar los estilos del diseño' },
};

/** For a name the model made up: it is never shown as it came. */
const UNKNOWN_TOOL: ToolCopy = { running: 'Usando una herramienta', done: 'Usó una herramienta', infinitive: 'usar una herramienta' };

/** Calls that never ran: the whole of what there is to say, with no code next to it. */
const NOT_RUN: Readonly<Record<string, (infinitive: string) => string>> = {
  output_cut: (infinitive) => `Era muy largo y se cortó antes de ${infinitive}. Ese cambio no se aplicó`,
  interrupted: (infinitive) => `El turno se cortó antes de ${infinitive}. Ese cambio no se aplicó`,
};

const notRunWords = (errorCode: string | undefined) => (errorCode !== undefined && Object.hasOwn(NOT_RUN, errorCode) ? NOT_RUN[errorCode] : undefined);

function activityText({ toolName, status, errorCode }: ActivityItem): string {
  const copy = (TOOL_COPY as Readonly<Partial<Record<string, ToolCopy>>>)[toolName] ?? (Object.hasOwn(DESIGN_TOOL_COPY, toolName) ? DESIGN_TOOL_COPY[toolName]! : UNKNOWN_TOOL);
  if (status === 'running') return copy.running;
  if (status === 'failed') return notRunWords(errorCode)?.(copy.infinitive) ?? `No se pudo: ${copy.infinitive}`;
  if (status === 'skipped') return `${copy.done} (no se ejecutó)`;
  return copy.done;
}

/** A code that says nothing to a person, in words; the others are shown as they come. */
const FAILURE_WORDS: Readonly<Record<string, string>> = { invalid_arguments: 'El agente armó mal el pedido' };

function failureReason(errorCode: string): ReactElement {
  const words = Object.hasOwn(FAILURE_WORDS, errorCode) ? FAILURE_WORDS[errorCode] : undefined;
  return words ? <span>({words})</span> : <code className={styles.code}>{errorCode}</code>;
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
  interrupted: { title: 'El turno se interrumpió', body: `El servidor se reinició. ${SAVED}`, action: 'Seguir desde acá' },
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
  if (error.code === 'stream_interrupted') {
    return { title: 'Se cortó la conexión', body: 'El agente puede seguir trabajando. Esperá: cuando termine vas a ver acá cómo quedó.' };
  }
  if (error.code === 'turn_lost') return { title: 'El turno se interrumpió', body: `${error.message} Podés pedirle que siga.`, action: 'Seguir' };
  if (error.code === 'rate_limited') return { title: 'Demasiados mensajes seguidos', body: 'Esperá un momento y volvé a intentar.' };
  return { title: 'El turno se interrumpió', body: error.message };
}

const RETRIED = 'La pantalla cambió: la releyó y probó otra vez';
const GAVE_UP = 'Volvió a cambiar. No se guardó nada';

/** A write refused because the screen had moved on, and what came of it in the same turn (state 11). */
function conflicts(items: readonly ThreadItem[]): ReadonlyMap<string, { text: string; status: 'skipped' | 'failed' }> {
  const found = new Map<string, { text: string; status: 'skipped' | 'failed' }>();
  let turn: ActivityItem[] = [];
  const close = (): void => {
    turn.forEach((item, at) => {
      if (item.errorCode !== 'version_conflict') return;
      const again = turn.slice(0, at).some((before) => before.toolName === item.toolName && before.errorCode === 'version_conflict');
      if (again) found.set(item.id, { text: GAVE_UP, status: 'failed' });
      else if (turn.slice(at + 1).some((after) => after.toolName === item.toolName)) found.set(item.id, { text: RETRIED, status: 'skipped' });
    });
    turn = [];
  };
  for (const item of items) {
    if (item.kind === 'user') close();
    else if (item.kind === 'activity' && Object.hasOwn(DESIGN_TOOL_COPY, item.toolName)) turn.push(item);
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
});

/** How close to the end still counts as following the conversation. */
const FOLLOW_MARGIN_PX = 48;

/** A conversation with the agent: messages, what it is doing, and how the turn ended. */
export function ChatThread(props: ChatThreadProps): ReactElement {
  const { items, busy, elapsedMs, finishReason, error, onContinue, afterMessage, children } = props;
  const logRef = useRef<HTMLDivElement | null>(null);
  const ending = busy ? undefined : error ? errorEnding(error) : finishReason ? ENDINGS[finishReason] : undefined;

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
    <div ref={logRef} onScroll={handleScroll} role="log" aria-live="polite" aria-label="Conversación" tabIndex={0} className={styles.log}>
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
