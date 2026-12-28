/**
 * `/o/:orgSlug/p/:projectSlug/construir` (PRD-046 phase 1, SDD-140, canvas `Construir-Chat*.dc.html`): one
 * chat field to start from; `construir/negocio` and `construir/producto` redirect here with `?tipo=`.
 * The kind is a hint for the agent and nothing is created until the person confirms it.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { can, construirDocumentKindSchema, type ConstruirDocumentKind } from '@prdm/contracts';
import { Button, ChatComposer, ChatThread, TaskPlan, ToggleChips, isQuotaExhausted } from '../components/index.js';
import { projectBasePath } from '../components/shell/project-nav.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import styles from './Construir.module.css';
import { useConversation, type UseConversation } from './construir/use-conversation.js';
import { useProjectShellContext } from './ProjectShell.js';

const KINDS: readonly { value: ConstruirDocumentKind; label: string }[] = [
  { value: 'BC', label: 'Caso de negocio' },
  { value: 'PRD', label: 'PRD' },
];

function NoPermission({ documentsPath }: { readonly documentsPath: string }): ReactElement {
  const navigate = useNavigate();
  return (
    <div className={styles.blocked}>
      <h1 className={styles.blockedTitle}>No podés construir en este proyecto</h1>
      <p className={styles.lead}>Para construir conversando necesitás permiso de edición y de uso del agente. Pedíselos a un admin del proyecto. No se creó nada.</p>
      <Button variant="primary" onClick={() => void navigate(documentsPath)}>
        Ver documentos
      </Button>
    </div>
  );
}

interface EntryProps {
  readonly kind: ConstruirDocumentKind | null;
  readonly onKind: (kind: ConstruirDocumentKind | null) => void;
  readonly onSend: (text: string) => void;
}

function Entry({ kind, onKind, onSend }: EntryProps): ReactElement {
  return (
    <div className={styles.entry}>
      <h1 className={styles.entryTitle}>¿Qué querés construir?</h1>
      <p className={styles.lead}>Contalo con tus palabras. El agente propone si es un caso de negocio o un PRD, pregunta lo que falta y escribe el borrador a la vista.</p>
      <ChatComposer onSend={onSend} rows={4} placeholder="Contá qué problema querés resolver" />
      <ToggleChips label="Qué querés armar (opcional)" options={KINDS} value={kind} onChange={onKind} />
    </div>
  );
}

function Workspace({ conversation, onNew }: { readonly conversation: UseConversation; readonly onNew: () => void }): ReactElement {
  const { state, send, stop } = conversation;
  const quotaSpent = isQuotaExhausted(state.error);
  const placeholder = quotaSpent ? 'Sin cupo hasta mañana' : state.busy ? 'Esperá a que termine, o detenelo' : 'Contá qué cambiar o preguntá algo';

  return (
    <div className={styles.workspace}>
      <section aria-label="Conversación con el agente" className={styles.chat}>
        <header className={styles.header}>
          <h1 className={styles.title}>Conversación</h1>
          <Button variant="ghost" onClick={onNew}>
            Nueva conversación
          </Button>
        </header>
        <ChatThread
          items={state.items}
          busy={state.busy}
          elapsedMs={state.elapsedMs}
          reasoningChars={state.reasoningChars}
          finishReason={state.finishReason}
          error={state.error}
          onContinue={() => send('Seguí desde donde quedaste.', null)}
        >
          {state.plan ? <TaskPlan plan={state.plan} stopped={state.finishReason === 'aborted'} /> : null}
        </ChatThread>
        <ChatComposer onSend={(text) => send(text, null)} busy={state.busy} onStop={stop} disabled={quotaSpent} placeholder={placeholder} />
      </section>
    </div>
  );
}

export function Construir(): ReactElement {
  const { orgSlug, projectSlug, subject } = useProjectShellContext();
  useDocumentTitle('Construir');
  const [params, setParams] = useSearchParams();
  const preselected = construirDocumentKindSchema.safeParse(params.get('tipo'));
  const [kind, setKind] = useState<ConstruirDocumentKind | null>(preselected.success ? preselected.data : null);
  const conversation = useConversation(orgSlug, projectSlug);
  const { conversationId, state } = conversation;

  useEffect(() => {
    if (conversationId) setParams({ conversacion: conversationId }, { replace: true });
  }, [conversationId, setParams]);

  if (!can(subject, 'use_agent') || !can(subject, 'edit_document')) {
    return <NoPermission documentsPath={`${projectBasePath(orgSlug, projectSlug)}/documents`} />;
  }

  function startOver(): void {
    conversation.reset();
    setKind(null);
    setParams({}, { replace: true });
  }

  if (state.items.length === 0) return <Entry kind={kind} onKind={setKind} onSend={(text) => conversation.send(text, kind)} />;

  return <Workspace conversation={conversation} onNew={startOver} />;
}
