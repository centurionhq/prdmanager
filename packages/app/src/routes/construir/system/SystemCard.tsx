/**
 * The agent's proposal about a design system, in the thread (SDD-153, WO-1012 and WO-1014, canvas
 * `Construir-Sistema*.dc.html`): nothing is written until the person presses the button. What the card shows
 * of a system or of a file is read with the person's own permissions, never taken from the model.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import type { ConstruirCardAnswer, DesignSystemCard, DesignSystemChanges, DesignSystemFile } from '@prdm/contracts';
import { analyzeArchive, analyzeFiles, type FileReading } from '../../../api/design-system.js';
import { ActionCard } from '../../../components/ActionCard/ActionCard.js';
import { contrastWarnings } from '../../../components/ColorTokens/contrast-report.js';
import { TextField } from '../../../components/TextField/TextField.js';
import { useLoad } from '../use-load.js';
import { systemError } from './system-errors.js';
import { base64, changedNames, changedValues, readFiles, summaryOf, totalOf } from './system-files.js';
import styles from './System.module.css';
import { useSystem } from './use-system.js';
import type { SystemStudio } from './use-system-studio.js';

const NAME_MAX = 80;

export interface SystemCardProps {
  readonly card: DesignSystemCard;
  readonly studio: SystemStudio;
  /** The files attached to the message field. */
  readonly files: readonly File[];
  readonly onAnswer: (answer: ConstruirCardAnswer) => void;
  readonly disabled?: boolean;
}

type Change<K> = Extract<DesignSystemCard['change'], { operation: K }>;
type Props<K> = SystemCardProps & { readonly change: Change<K> };

type Extra = { name?: string; files?: DesignSystemFile[]; archive?: string };

const answering = ({ card, onAnswer }: SystemCardProps) => ({
  accept: (extra: Extra = {}) => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: true, ...extra }),
  decline: () => onAnswer({ cardId: card.id, kind: 'confirm', confirmed: false }),
});

const changing = (changes: DesignSystemChanges | undefined): string => {
  const names = changedNames(changes);
  return names.length > 0 ? names.join(', ') : '';
};

function Create(props: Props<'create'>): ReactElement {
  const { card, change, disabled } = props;
  const [name, setName] = useState(card.title.slice(0, NAME_MAX));
  const { accept, decline } = answering(props);
  // The name is the field's: the server writes that one, not a proposed one.
  const { name: _ignored, ...proposed } = change.changes ?? {};
  const changed = changing(proposed);
  const from = change.from ? `Parte de ${change.from.name}` : 'Arranca vacío';
  return (
    <ActionCard
      title="Crear design system (borrador)"
      accept="Crear borrador"
      disabled={disabled || name.trim() === ''}
      dismiss="No crear"
      onDismiss={decline}
      onAccept={() => accept({ name: name.trim() })}
    >
      <TextField label="Nombre" value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <p>{changed ? `${from} y cambia ${changed}.` : `${from}.`}</p>
      <Values changes={proposed} />
    </ActionCard>
  );
}

/** A system read from a site or a repository (R10.5): the card names what will be read; nothing is until the click. */
function FromSource(props: Props<'from_source'>): ReactElement {
  const { card, change, disabled } = props;
  const [name, setName] = useState(card.title.slice(0, NAME_MAX));
  const { accept, decline } = answering(props);
  const { request } = change;
  return (
    <ActionCard title="Crear design system (borrador)" accept="Crear borrador" disabled={disabled || name.trim() === ''} dismiss="No crear" onDismiss={decline} onAccept={() => accept({ name: name.trim() })}>
      <TextField label="Nombre" value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <p>
        Leo los estilos de <code>{request.source === 'url' ? request.url : request.repository}</code> y queda como borrador.
        {request.source === 'repository' ? ' No se clona ni se ejecuta nada.' : ''}
      </p>
      {request.source === 'repository' ? (
        <ul className={styles.values} aria-label="Archivos a leer">
          {request.paths.map((path) => (
            <li key={path}>
              <code>{path}</code>
            </li>
          ))}
        </ul>
      ) : null}
    </ActionCard>
  );
}

function Duplicate(props: Props<'duplicate'>): ReactElement {
  const { card, change, studio, disabled } = props;
  const { system } = useSystem(studio, change.systemId);
  const { accept, decline } = answering(props);
  const changed = changing(change.changes);
  const approved = system?.status !== 'draft';
  return (
    <ActionCard
      title={approved ? `${card.title} está aprobado` : `Duplicar «${card.title}»`}
      accept="Duplicar como borrador"
      disabled={disabled}
      dismiss="No"
      onDismiss={decline}
      onAccept={() => accept()}
    >
      <p>
        {approved ? 'No se edita en el lugar. ' : ''}
        {changed ? `Se duplica como borrador y ahí cambia ${changed}.` : 'Se duplica como borrador.'}
      </p>
      <Values changes={change.changes} />
    </ActionCard>
  );
}

function Values({ changes }: { readonly changes: DesignSystemChanges | undefined }): ReactElement | null {
  const values = changedValues(changes);
  if (values.length === 0) return null;
  return (
    <ul className={styles.values} aria-label="Valores propuestos">
      {values.map(({ label, value }) => (
        <li key={label}>
          {label}: <code>{value}</code>
        </li>
      ))}
    </ul>
  );
}

function Edit(props: Props<'edit'>): ReactElement {
  const { card, change, disabled } = props;
  const { accept, decline } = answering(props);
  return (
    <ActionCard title={`Guardar versión ${change.version + 1} de «${card.title}»`} accept="Guardar versión" disabled={disabled} dismiss="Cancelar" onDismiss={decline} onAccept={() => accept()}>
      <Values changes={change.changes} />
    </ActionCard>
  );
}

function Approve(props: Props<'approve'>): ReactElement {
  const { card, change, studio, disabled } = props;
  const { system, error } = useSystem(studio, change.systemId);
  const { accept, decline } = answering(props);
  if (!studio.canApprove) {
    return (
      <ActionCard title="No podés aprobar" accept="Aprobar" disabled onAccept={() => {}}>
        <p>Pide rol de administrador del proyecto. El borrador se puede seguir editando.</p>
      </ActionCard>
    );
  }
  const warnings = system?.document ? contrastWarnings(system.document.tokens.color) : [];
  return (
    <ActionCard title={`Aprobar ${card.title} v${change.version}`} accept="Aprobar" disabled={disabled || !system} dismiss="Cancelar" onDismiss={decline} onAccept={() => accept()}>
      <p>Queda tu nombre y la hora. Yo no puedo aprobar: lo confirmás vos.</p>
      {warnings.map((warning) => (
        <p key={warning} className={styles.callout}>
          {warning}
        </p>
      ))}
      {error && !system ? <p role="alert">{systemError(error)}</p> : null}
    </ActionCard>
  );
}

function Activate(props: Props<'activate'>): ReactElement {
  const { card, change, studio, disabled } = props;
  const { accept, decline } = answering(props);
  const refused = change.adminOnly && !studio.canApprove;
  return (
    <ActionCard title={`Fijar «${card.title}» por defecto`} accept="Fijar por defecto" disabled={disabled || refused} dismiss="Cancelar" onDismiss={decline} onAccept={() => accept()}>
      <p>Los diseños nuevos del proyecto lo usan. Pide rol de administrador y un sistema aprobado.</p>
      {refused ? <p className={styles.callout}>No podés: lo tiene que fijar un administrador del proyecto.</p> : null}
    </ActionCard>
  );
}

/** A card whose files could not be read, or are not there. */
function Unready({ title, accept, dismiss, onDismiss, children }: { readonly title: string; readonly accept: string; readonly dismiss: string; readonly onDismiss: () => void; readonly children: ReactNode }): ReactElement {
  return (
    <ActionCard title={title} accept={accept} disabled dismiss={dismiss} onDismiss={onDismiss} onAccept={() => {}}>
      {children}
    </ActionCard>
  );
}

const TEXT_FILE = /\.(css|md|json)$/i;
const ARCHIVE = /\.zip$/i;

const keyOf = (files: readonly File[]): string => files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|');

/** Reads the attached files once per set of them; `refused` puts what was wrong on the canvas. */
function useAnalysis<T>(key: string | null, run: () => Promise<T>, shown: (read: T) => void, refused: (reason: string) => void): { read: T | null; failed: boolean } {
  const loaded = useLoad(key, async () => {
    try {
      const read = await run();
      shown(read);
      return read;
    } catch (error: unknown) {
      refused(systemError(error));
      throw error;
    }
  });
  const current = loaded.dataKey === key;
  return { read: current ? loaded.data : null, failed: loaded.error !== null && loaded.error !== undefined };
}

function sentence(files: readonly FileReading[]): string {
  const ignored = files.filter((file) => file.ignored.length > 0).map((file) => `${file.ignored.length === 1 ? '1 valor' : `${file.ignored.length} valores`} de ${file.name} ${file.ignored.length === 1 ? 'se ignora' : 'se ignoran'}.`);
  const unread = files.filter((file) => !file.recognized).map((file) => `${file.name} no se reconoce.`);
  return [`${summaryOf(totalOf(files))}.`, ...ignored, ...unread].join(' ');
}

function FromFiles(props: Props<'from_files'>): ReactElement {
  const { card, studio, disabled } = props;
  const texts = props.files.filter((file) => TEXT_FILE.test(file.name));
  const { accept, decline } = answering(props);
  const { read, failed } = useAnalysis(
    texts.length > 0 ? keyOf(texts) : null,
    async () => {
      const files = await readFiles(texts);
      return { files, ...(await analyzeFiles(studio.orgSlug, studio.projectSlug, card.title, files)) };
    },
    (result) => studio.show({ kind: 'recognized', files: result.readings }),
    (reason) => studio.show({ kind: 'refused', reasons: [reason] }),
  );

  if (texts.length === 0 || failed) {
    return (
      <Unready title={failed ? 'No se creó nada' : 'Crear borrador desde archivos'} accept="Crear borrador" dismiss="No crear" onDismiss={decline}>
        <p>{failed ? 'Ningún archivo trae tokens que pueda leer. Los motivos están a la derecha.' : 'Adjuntá CSS de variables, DESIGN.md o JSON de tokens.'}</p>
      </Unready>
    );
  }
  return (
    <ActionCard
      title={`Crear borrador desde ${texts.length === 1 ? '1 archivo' : `${texts.length} archivos`}`}
      accept="Crear borrador"
      disabled={disabled || !read}
      dismiss="No crear"
      onDismiss={decline}
      onAccept={() => accept({ files: read!.files })}
    >
      <p>Se llama «{card.title}».</p>
      <p>{read ? sentence(read.readings) : 'Leyendo los archivos…'}</p>
    </ActionCard>
  );
}

function ImportReady({ file, document, ...props }: SystemCardProps & { readonly file: string; readonly document: { name: string; tokens: number; components: number; archive: string } }): ReactElement {
  const [name, setName] = useState(`${document.name} (importado)`.slice(0, NAME_MAX));
  const { accept, decline } = answering(props);
  return (
    <ActionCard title="Importar como borrador" accept="Importar" disabled={props.disabled} dismiss="Cancelar" onDismiss={decline} onAccept={() => accept({ archive: document.archive, ...(name.trim() ? { name: name.trim() } : {}) })}>
      <p>
        <code>{file}</code> · {document.tokens} tokens, {document.components} componentes.
      </p>
      <TextField label="Nombre" value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
    </ActionCard>
  );
}

function Import(props: Props<'import'>): ReactElement {
  const { studio } = props;
  const file = props.files.find((candidate) => ARCHIVE.test(candidate.name));
  const { decline } = answering(props);
  const { read, failed } = useAnalysis(
    file ? keyOf([file]) : null,
    async () => {
      const archive = await base64(file!);
      return { archive, document: await analyzeArchive(studio.orgSlug, studio.projectSlug, archive) };
    },
    (result) => studio.show({ kind: 'preview', document: result.document }),
    (reason) => studio.show({ kind: 'refused', reasons: [reason] }),
  );

  if (!file || failed || !read) {
    return (
      <Unready title={failed ? 'No se importó nada' : 'Importar como borrador'} accept="Importar" dismiss="Cancelar" onDismiss={decline}>
        <p>{failed ? 'El archivo no es un design system válido. A la derecha está el motivo.' : file ? 'Leyendo el archivo…' : 'Adjuntá el .zip.'}</p>
      </Unready>
    );
  }
  const { tokens, components, name } = read.document;
  const total = [tokens.typography, tokens.spacing, tokens.radius, tokens.shadow].reduce((sum, group) => sum + Object.keys(group).length, new Set([...Object.keys(tokens.color.light), ...Object.keys(tokens.color.dark)]).size);
  return <ImportReady key={read.archive} {...props} file={file.name} document={{ name, tokens: total, components: components.length, archive: read.archive }} />;
}

export function SystemCard(props: SystemCardProps): ReactElement {
  const { change } = props.card;
  const key = props.card.id;
  switch (change.operation) {
    case 'create':
      return <Create key={key} {...props} change={change} />;
    case 'duplicate':
      return <Duplicate key={key} {...props} change={change} />;
    case 'edit':
      return <Edit key={key} {...props} change={change} />;
    case 'approve':
      return <Approve key={key} {...props} change={change} />;
    case 'activate':
      return <Activate key={key} {...props} change={change} />;
    case 'from_files':
      return <FromFiles key={key} {...props} change={change} />;
    case 'from_source':
      return <FromSource key={key} {...props} change={change} />;
    case 'import':
      return <Import key={key} {...props} change={change} />;
  }
}

