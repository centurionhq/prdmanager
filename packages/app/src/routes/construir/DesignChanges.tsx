/**
 * The design side of the conversation (SDD-161, SDD-162): the change in progress, what came of it, and its
 * undo and redo. An undo is made against the revision the change left, so it takes back that one and no other;
 * once the design has moved on, the person is taken to its versions instead.
 */
import { useState, type ReactElement } from 'react';
import type { ConstruirDesignEdit, DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { listDesignLocks, unlockDesignElement } from '../../api/design-edit.js';
import { getDesignFile, stepDesign } from '../../api/design.js';
import { discardDesignCopy } from '../../api/construir.js';
import { errorMessage } from '../../api/error-message.js';
import { DesignCard } from '../../components/AgentChanges/DesignCard.js';
import { readElement } from './element/element-source.js';
import { elementName, type ElementName } from './design-work.js';
import type { HandMove } from './element/use-element-toolbar.js';
import type { ConstruirState, DesignCopy } from './turn-reducer.js';

export interface DesignChangesProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designs: readonly DesignProject[];
  readonly state: ConstruirState;
  /** The label of the element the turn is about, while it is still picked. */
  readonly label: (designId: string, elementId: string) => string | undefined;
  readonly onChanged: () => void;
  readonly onVersions: (designId: string) => void;
  readonly onRetry: () => void;
  /** A lock was taken off from the chat: the canvas reads them again. */
  readonly onUnlocked: () => void;
  /** The last element the person reordered on the canvas (WO-951). */
  readonly moved?: HandMove | null;
  /** Whose board a copy is taken off (WO-963). */
  readonly conversationId?: string | null;
}

/** Where a change stands after what the person has done with it here. */
interface Step {
  /** The revision on which this change, or its undo, is the last thing of the design. */
  readonly latest: number;
  readonly undone: boolean;
  /** The server said it had moved on. */
  readonly stale?: boolean;
  readonly error?: string;
}

type PatchKind = NonNullable<ConstruirDesignEdit['element']>['changes'][number];
const DONE: Readonly<Record<PatchKind, string>> = {
  'set-text': 'el texto',
  'set-rich-text': 'el formato',
  'set-block': 'el formato',
  'set-style': 'el estilo',
  'set-link': 'el enlace',
  'set-image': 'la imagen',
  'set-attributes': 'los atributos',
  'replace-element': 'el contenido',
  remove: 'lo que había: quitó el elemento',
  move: 'la posición',
};

const list = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} y ${items.at(-1)}`);
const screensOf = (count: number): string => (count === 1 ? '1 pantalla' : `${count} pantallas`);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const SLIDES_DONE = { move: 'Reordenó las diapositivas', duplicate: 'Duplicó', delete: 'Borró' } as const;

function whatChanged({ element, variables, screens, revision, slides, source }: ConstruirDesignEdit): string {
  if (source) return `Cambió el código de ${source.path} · versión ${revision}`;
  if (slides) return `${SLIDES_DONE[slides.action]}${slides.action === 'move' ? '' : ` «${slides.title}»`} · versión ${revision}`;
  const what = element ? list([...new Set(element.changes.map((change) => DONE[change]))]) : `${list(variables.map((variable) => variable.name))} en ${screensOf(screens.length)}`;
  return `Cambió ${what} · versión ${revision}`;
}

function detail(edit: ConstruirDesignEdit, designs: readonly DesignProject[]): string[] {
  if (edit.element) return [edit.element.summary];
  if (edit.source) return [edit.source.summary];
  if (edit.slides) {
    const { action, title, number, lostComments } = edit.slides;
    if (action === 'move') return [`«${title}» quedó en el lugar ${number}.`];
    if (action === 'duplicate') return [`La copia es la diapositiva ${number}.`];
    if (lostComments === 0) return [];
    return [lostComments === 1 ? 'Su comentario quedó como «perdido»; no se descarta.' : `Sus ${lostComments} comentarios quedaron como «perdidos»; no se descartan.`];
  }
  const written = edit.literals.reduce((total, literal) => total + literal.count, 0);
  const differed = edit.variables.filter((variable) => new Set(variable.previous).size > 1).map((variable) => variable.name);
  const others = designs.filter((design) => design.id !== edit.designId).map((design) => `«${design.title}»`);
  return [
    `${list(edit.screens)}.`,
    ...(written > 0 ? [written === 1 ? '1 lugar escrito a mano, sin variable, quedó como estaba.' : `${written} lugares escritos a mano, sin variable, quedaron como estaban.`] : []),
    ...(differed.length > 0 ? [`Las pantallas tenían valores distintos de ${list(differed)}: quedaron todas con el nuevo.`] : []),
    ...(others.length > 0 ? [others.length === 1 ? `${others[0]} es otro diseño y no cambia.` : `${list(others)} son otros diseños y no cambian.`] : []),
  ];
}

interface ChangeProps extends Pick<DesignChangesProps, 'orgSlug' | 'projectSlug' | 'designs' | 'onChanged' | 'onVersions'> {
  readonly edit: ConstruirDesignEdit;
  readonly design: DesignProject;
  readonly name: ElementName;
  readonly disabled: boolean;
  /** Instead of what the edit says of itself, for a change made by hand. */
  readonly said?: string;
}

function Change({ orgSlug, projectSlug, designs, edit, design, name, disabled, said, onChanged, onVersions }: ChangeProps): ReactElement {
  const [step, setStep] = useState<Step>({ latest: edit.revision, undone: false });
  const [pending, setPending] = useState(false);

  function walk(direction: 'undo' | 'redo'): void {
    setPending(true);
    setStep((now) => ({ latest: now.latest, undone: now.undone }));
    stepDesign(orgSlug, projectSlug, edit.designId, direction, step.latest)
      .then(
        ({ revision }) => setStep({ latest: revision, undone: direction === 'undo' }),
        (error: unknown) => {
          const conflict = error instanceof ApiClientError && error.status === 409;
          const locked = conflict && error.code === 'element_locked';
          const text = locked ? `Hay un elemento bloqueado que eso cambiaría: no se ${direction === 'undo' ? 'deshizo' : 'rehizo'} nada.` : errorMessage(error);
          setStep((now) => (conflict && !locked ? { ...now, stale: true } : { ...now, error: text }));
        },
      )
      .finally(() => {
        setPending(false);
        onChanged();
      });
  }

  const meta = said === undefined ? whatChanged(edit) : `${said} · versión ${edit.revision}`;

  if (step.stale || design.revision > step.latest) {
    return (
      <DesignCard
        title="Ya hay cambios posteriores"
        meta={meta}
        lines={['Deshacer desde acá tocaría otra cosa. Elegí la versión a la que querés volver.']}
        action={{ label: 'Ver en Versiones', onClick: () => onVersions(edit.designId) }}
      />
    );
  }
  const many = !edit.element && edit.screens.length > 1 ? edit.screens.length : 0;
  const busy = disabled || pending;
  if (step.undone) {
    const back = edit.slides ? 'Las diapositivas volvieron a como estaban.' : many ? `Las ${many} pantallas volvieron a como estaban.` : `${capital(edit.element ? name.the : 'la pantalla')} volvió a como estaba.`;
    return (
      <DesignCard title="Cambio deshecho" meta={`Deshizo el cambio · versión ${step.latest}`} lines={[back]} action={{ label: 'Rehacer', icon: '↷', disabled: busy, onClick: () => walk('redo') }} error={step.error} />
    );
  }
  return (
    <DesignCard
      title={edit.slides ? (edit.slides.action === 'delete' ? 'Se puede deshacer' : 'Listo') : edit.element ? 'Listo' : `${screensOf(edit.screens.length)} ${edit.screens.length === 1 ? 'actualizada' : 'actualizadas'}`}
      meta={meta}
      lines={said === undefined ? detail(edit, designs) : []}
      action={{ label: many ? `Deshacer en las ${many}` : 'Deshacer', icon: '↶', disabled: busy, onClick: () => walk('undo') }}
      error={step.error}
    />
  );
}

interface LockedProps extends Pick<DesignChangesProps, 'orgSlug' | 'projectSlug' | 'onRetry' | 'onUnlocked'> {
  readonly designId: string;
  readonly path: string;
  readonly elementId: string;
}

/** A person's lock stopped the agent: only a person takes it off, here or on the element (SDD-163, E-10). */
function Locked({ orgSlug, projectSlug, designId, path, elementId, onUnlocked, onRetry }: LockedProps): ReactElement {
  const [state, setState] = useState<{ pending?: boolean; done?: boolean; error?: string }>({});

  async function unlock(): Promise<void> {
    setState({ pending: true });
    try {
      const [file, locks] = await Promise.all([getDesignFile(orgSlug, projectSlug, designId, path), listDesignLocks(orgSlug, projectSlug, designId)]);
      // The lock may be on what holds the element, not on the element itself.
      const element = readElement(file.content, elementId);
      const lineage = element?.lineage ?? [elementId];
      const here = locks.filter((candidate) => candidate.path === path);
      const covering = here.filter((candidate) => lineage.includes(candidate.elementId));
      // One inside it also stops the change, and is not what the card offered to take off.
      if (covering.length === 0 && here.some((candidate) => element?.inside.includes(candidate.elementId))) {
        setState({ error: 'El candado está en un elemento de adentro: desbloquealo desde el lienzo.' });
        return;
      }
      for (const lock of covering) {
        await unlockDesignElement(orgSlug, projectSlug, designId, { path, elementId: lock.elementId });
      }
      setState({ done: true });
      onUnlocked();
    } catch (error: unknown) {
      setState({ error: errorMessage(error) });
    }
  }

  if (state.done) return <DesignCard title="No apliqué el cambio" lines={['Ya está desbloqueado. Tu pedido sigue acá.']} action={{ label: 'Reintentar', primary: true, onClick: onRetry }} />;
  return (
    <DesignCard
      title="Elemento bloqueado"
      lines={['Ni yo ni la edición a mano lo cambiamos hasta que lo desbloquees vos.']}
      action={{ label: 'Desbloquear', disabled: state.pending, onClick: () => void unlock() }}
      error={state.error}
    />
  );
}

interface CopiedProps extends Pick<DesignChangesProps, 'orgSlug' | 'projectSlug' | 'onChanged'> {
  readonly conversationId: string;
  readonly copy: DesignCopy;
}

function Copied({ orgSlug, projectSlug, conversationId, copy, onChanged }: CopiedProps): ReactElement {
  const [state, setState] = useState<{ pending?: boolean; done?: boolean; error?: string }>({});

  function discard(): void {
    setState({ pending: true });
    discardDesignCopy(orgSlug, projectSlug, conversationId, copy.designId)
      .then(
        () => setState({ done: true }),
        (error: unknown) => setState({ error: error instanceof ApiClientError && error.status === 409 ? 'La copia ya cambió: no se puede deshacer desde acá.' : errorMessage(error) }),
      )
      .finally(onChanged);
  }

  if (state.done) return <DesignCard title="Copia deshecha" lines={[`«${copy.title}» salió del lienzo.`]} />;
  return (
    <DesignCard
      title="Listo"
      meta={`Creó «${copy.title}»`}
      lines={[`Copiado de «${copy.sourceTitle}», versión ${copy.version}. Queda sin documento y sin versión aprobada.`]}
      action={{ label: 'Deshacer', icon: '↶', disabled: state.pending, onClick: discard }}
      error={state.error}
    />
  );
}

/** What the tool that tried the change said. */
function refusalCode(items: ConstruirState['items']): string | undefined {
  // Only what was tried for this message: an earlier turn's refusal is not this one's.
  const tried = items.slice(items.findLastIndex((item) => item.kind === 'user') + 1).reverse().find((item) => item.kind === 'activity' && (item.toolName === 'edit_design_element' || item.toolName === 'set_design_tokens' || item.toolName === 'edit_design_source'));
  return tried?.kind === 'activity' ? tried.errorCode : undefined;
}

/** The server's refusals of markup a design may not hold. */
const NOT_ALLOWED = new Set(['edit_rejected', 'invalid_replacement', 'invalid_attribute', 'invalid_value', 'unsafe_source']);

/** Why the change was not made. */
function refusal(code: string | undefined, name: ElementName | null): string {
  const what = name?.the ?? 'los estilos';
  if (code && NOT_ALLOWED.has(code)) return 'No se guardó: las pantallas no admiten código, manejadores ni direcciones de afuera. No cambió nada en el diseño.';
  if (code === 'version_conflict') return `Alguien está editando ${name ? what : 'el diseño'}.`;
  if (code === 'element_locked') return 'Hay un elemento bloqueado que ese cambio tocaría.';
  if (code === 'design_busy') return 'El diseño se está generando.';
  return `No pude cambiar ${what}.`;
}

export function DesignChanges({ orgSlug, projectSlug, designs, state, label, onChanged, onVersions, onRetry, onUnlocked, moved = null, conversationId = null }: DesignChangesProps): ReactElement {
  const work = state.designWork;
  const name = work?.elementId ? elementName(label(work.designId, work.elementId)) : null;
  // Only the last change of each design: an earlier one is not what an undo would take back.
  const last = [...new Map(state.designEdits.map((edit) => [edit.designId, edit])).values()];
  // A turn that broke says so by itself, with its own way to go on.
  const notApplied = work?.status === 'failed' && !state.busy && !state.error && state.finishReason !== 'error';
  const code = refusalCode(state.items);

  const movedDesign = moved && designs.find((candidate) => candidate.id === moved.designId);

  return (
    <>
      {last.map((edit) => {
        const design = designs.find((candidate) => candidate.id === edit.designId);
        return design ? (
          <Change
            key={`${edit.designId}:${edit.revision}`}
            orgSlug={orgSlug}
            projectSlug={projectSlug}
            designs={designs}
            edit={edit}
            design={design}
            name={elementName(edit.element ? label(edit.designId, edit.element.elementId) : undefined)}
            disabled={state.busy}
            onChanged={onChanged}
            onVersions={onVersions}
          />
        ) : null;
      })}
      {state.copy && conversationId ? (
        <Copied key={state.copy.designId} orgSlug={orgSlug} projectSlug={projectSlug} conversationId={conversationId} copy={state.copy} onChanged={onChanged} />
      ) : null}
      {movedDesign ? (
        <Change
          key={`moved:${moved.designId}:${moved.revision}`}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          designs={designs}
          edit={{ designId: moved.designId, revision: moved.revision, screens: [moved.path], variables: [], literals: [] }}
          design={movedDesign}
          name={elementName(undefined)}
          said={moved.text}
          disabled={state.busy}
          onChanged={onChanged}
          onVersions={onVersions}
        />
      ) : null}
      {work?.status === 'working' && state.busy ? (
        <DesignCard
          title={name ? `Cambiando ${name.the}…` : 'Cambiando los estilos del diseño…'}
          lines={[name ? 'Sólo se toca ese elemento.' : 'Sólo se tocan las pantallas de este diseño.']}
          working
        />
      ) : null}
      {notApplied && code === 'element_locked' && work.elementId ? (
        <Locked key={`${work.designId}:${work.elementId}`} orgSlug={orgSlug} projectSlug={projectSlug} designId={work.designId} path={work.screens[0]!} elementId={work.elementId} onUnlocked={onUnlocked} onRetry={onRetry} />
      ) : notApplied ? (
        <DesignCard title="No apliqué el cambio" lines={[`${refusal(code, name)} Tu pedido sigue acá.`]} action={{ label: 'Reintentar', primary: true, onClick: onRetry }} />
      ) : null}
    </>
  );
}
