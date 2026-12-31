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
import { systemMessages } from './system.messages.js';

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
  const t = systemMessages();
  return (
    <ActionCard
      title={t.createTitle}
      accept={t.createDraft}
      disabled={disabled || name.trim() === ''}
      dismiss={t.dontCreate}
      onDismiss={decline}
      onAccept={() => accept({ name: name.trim() })}
    >
      <TextField label={t.name} value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <p>{t.basedOn(change.from?.name ?? null, changed)}</p>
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
  const t = systemMessages();
  return (
    <ActionCard title={t.createTitle} accept={t.createDraft} disabled={disabled || name.trim() === ''} dismiss={t.dontCreate} onDismiss={decline} onAccept={() => accept({ name: name.trim() })}>
      <TextField label={t.name} value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <p>
        {t.readStyles}
        <code>{request.source === 'url' ? request.url : request.repository}</code>
        {t.staysDraft}
        {request.source === 'repository' ? t.nothingCloned : ''}
      </p>
      {request.source === 'repository' ? (
        <ul className={styles.values} aria-label={t.filesToRead}>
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
  const t = systemMessages();
  return (
    <ActionCard
      title={approved ? t.isApproved(card.title) : t.duplicateTitle(card.title)}
      accept={t.duplicateAsDraft}
      disabled={disabled}
      dismiss={t.no}
      onDismiss={decline}
      onAccept={() => accept()}
    >
      <p>{t.duplicated(approved, changed)}</p>
      <Values changes={change.changes} />
    </ActionCard>
  );
}

function Values({ changes }: { readonly changes: DesignSystemChanges | undefined }): ReactElement | null {
  const values = changedValues(changes);
  if (values.length === 0) return null;
  return (
    <ul className={styles.values} aria-label={systemMessages().proposedValues}>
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
  const t = systemMessages();
  return (
    <ActionCard title={t.saveVersionOf(change.version + 1, card.title)} accept={t.saveVersion} disabled={disabled} dismiss={t.cancel} onDismiss={decline} onAccept={() => accept()}>
      <Values changes={change.changes} />
    </ActionCard>
  );
}

function Approve(props: Props<'approve'>): ReactElement {
  const { card, change, studio, disabled } = props;
  const { system, error } = useSystem(studio, change.systemId);
  const { accept, decline } = answering(props);
  const t = systemMessages();
  if (!studio.canApprove) {
    return (
      <ActionCard title={t.cannotApprove} accept={t.approve} disabled onAccept={() => {}}>
        <p>{t.needsAdmin}</p>
      </ActionCard>
    );
  }
  const warnings = system?.document ? contrastWarnings(system.document.tokens.color) : [];
  return (
    <ActionCard title={t.approveTitle(card.title, change.version)} accept={t.approve} disabled={disabled || !system} dismiss={t.cancel} onDismiss={decline} onAccept={() => accept()}>
      <p>{t.yourName}</p>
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
  const t = systemMessages();
  return (
    <ActionCard title={t.activateTitle(card.title)} accept={t.setDefault} disabled={disabled || refused} dismiss={t.cancel} onDismiss={decline} onAccept={() => accept()}>
      <p>{t.activateBody}</p>
      {refused ? <p className={styles.callout}>{t.cannotActivate}</p> : null}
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
  const t = systemMessages();
  const ignored = files.filter((file) => file.ignored.length > 0).map((file) => t.ignored(file.ignored.length, file.name));
  const unread = files.filter((file) => !file.recognized).map((file) => t.notRecognizedFile(file.name));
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

  const t = systemMessages();

  if (texts.length === 0 || failed) {
    return (
      <Unready title={failed ? t.nothingCreated : t.fromFilesTitle} accept={t.createDraft} dismiss={t.dontCreate} onDismiss={decline}>
        <p>{failed ? t.noTokens : t.attachSources}</p>
      </Unready>
    );
  }
  return (
    <ActionCard
      title={t.fromFiles(texts.length)}
      accept={t.createDraft}
      disabled={disabled || !read}
      dismiss={t.dontCreate}
      onDismiss={decline}
      onAccept={() => accept({ files: read!.files })}
    >
      <p>{t.calledAs(card.title)}</p>
      <p>{read ? sentence(read.readings) : t.readingFiles}</p>
    </ActionCard>
  );
}

function ImportReady({ file, document, ...props }: SystemCardProps & { readonly file: string; readonly document: { name: string; tokens: number; components: number; archive: string } }): ReactElement {
  const t = systemMessages();
  const [name, setName] = useState(t.imported(document.name).slice(0, NAME_MAX));
  const { accept, decline } = answering(props);
  return (
    <ActionCard title={t.importTitle} accept={t.import} disabled={props.disabled} dismiss={t.cancel} onDismiss={decline} onAccept={() => accept({ archive: document.archive, ...(name.trim() ? { name: name.trim() } : {}) })}>
      <p>
        <code>{file}</code> · {t.importSummary(document.tokens, document.components)}
      </p>
      <TextField label={t.name} value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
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

  const t = systemMessages();

  if (!file || failed || !read) {
    return (
      <Unready title={failed ? t.nothingImported : t.importTitle} accept={t.import} dismiss={t.cancel} onDismiss={decline}>
        <p>{failed ? t.invalidArchive : file ? t.readingFile : t.attachZip}</p>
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

