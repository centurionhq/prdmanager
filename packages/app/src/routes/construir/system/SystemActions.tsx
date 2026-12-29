/**
 * The cards of the conversation about design systems (SDD-153, WO-1019 and WO-1020, canvas
 * `Construir-Sistema*.dc.html`): nothing is written, approved, fixed or brought in without a press here.
 */
import { useState, type ReactElement } from 'react';
import {
  activateSystem,
  approveSystem,
  changeSystem,
  createSystem,
  createSystemFromFiles,
  exportSystem,
  getSystem,
  importSystem,
  type ExportFormat,
} from '../../../api/design-system.js';
import { ActionCard } from '../../../components/ActionCard/ActionCard.js';
import { Button } from '../../../components/Button/Button.js';
import { FileField } from '../../../components/FileField/FileField.js';
import { TextField } from '../../../components/TextField/TextField.js';
import { isStale, systemError } from './system-errors.js';
import styles from './System.module.css';
import type { SystemRequest, SystemStudio } from './use-system-studio.js';

const MAX_ARCHIVE_BYTES = 1024 * 1024;
const MAX_UPLOAD_FILES = 5;
const MAX_UPLOAD_CHARS = 100_000;
const NAME_MAX = 80;

/** Runs a write and turns its refusal into what the card shows. */
async function writing<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error: unknown) {
    throw new Error(systemError(error));
  }
}

const base64 = async (file: Blob): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};

interface CardProps<K extends SystemRequest['kind']> {
  readonly studio: SystemStudio;
  readonly request: Extract<SystemRequest, { kind: K }>;
}

function Activate({ studio, request }: CardProps<'activate' | 'offer-default'>): ReactElement {
  const offered = request.kind === 'offer-default';
  return (
    <ActionCard
      title={offered ? '¿Fijarlo por defecto?' : `Fijar «${request.name}» por defecto`}
      accept="Fijar por defecto"
      dismiss={offered ? 'Ahora no' : 'Cancelar'}
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        await writing(activateSystem(studio.orgSlug, studio.projectSlug, request.id));
        studio.ask(null);
        studio.say({ tone: 'ok', text: `«${request.name}» es el sistema por defecto` });
        studio.changed();
      }}
    >
      <p>{offered ? `Los diseños nuevos usarían ${request.name}.` : 'Los diseños nuevos del proyecto lo usan. Uno del proyecto pide rol de administrador y estar aprobado.'}</p>
    </ActionCard>
  );
}

function Approve({ studio, request }: CardProps<'approve'>): ReactElement {
  if (!studio.canApprove) {
    return (
      <ActionCard title="No podés aprobar" accept="Aprobar" disabled onAccept={() => {}} dismiss="Cerrar" onDismiss={() => studio.ask(null)}>
        <p>Pide rol de administrador del proyecto. El borrador se puede seguir editando.</p>
      </ActionCard>
    );
  }
  const { id, name, version } = request;
  return (
    <ActionCard
      title={`Aprobar ${name} v${version}`}
      accept="Aprobar"
      dismiss="Cancelar"
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        try {
          await approveSystem(studio.orgSlug, studio.projectSlug, id, version);
        } catch (error: unknown) {
          if (!isStale(error)) throw new Error(systemError(error));
          const current = await getSystem(studio.orgSlug, studio.projectSlug, id);
          studio.ask(null);
          studio.say({ tone: 'error', text: `No se aprobó: hay una v${current.version} guardada mientras mirabas. No se pisó nada.` });
          studio.show({ kind: 'history', id, newer: current.version });
          studio.changed();
          return;
        }
        studio.ask({ kind: 'offer-default', id, name });
        studio.say({ tone: 'ok', text: `Aprobado: ${name} v${version}` });
        studio.changed();
      }}
    >
      <p>Queda tu nombre y la hora. El agente no puede aprobar: lo confirmás vos.</p>
      {request.warnings.map((warning) => (
        <p key={warning} className={styles.callout}>
          {warning}
        </p>
      ))}
    </ActionCard>
  );
}

function opened(studio: SystemStudio, id: string, said: string): void {
  studio.ask(null);
  studio.say({ tone: 'ok', text: said });
  studio.show({ kind: 'editor', id });
  studio.changed();
  studio.reveal();
}

function Duplicate({ studio, request }: CardProps<'duplicate'>): ReactElement {
  return (
    <ActionCard
      title={`${request.name} está aprobado`}
      accept="Duplicar como borrador"
      dismiss="No"
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        const name = `${request.name} (copia)`.slice(0, NAME_MAX);
        const created = await writing(createSystem(studio.orgSlug, studio.projectSlug, { name, from: request.id }));
        opened(studio, created.id, `Creé el borrador «${name}»`);
      }}
    >
      <p>No se edita en el lugar. Se duplica como borrador y lo cambiás ahí.</p>
    </ActionCard>
  );
}

function Create({ studio, request }: CardProps<'create'>): ReactElement {
  const [name, setName] = useState('');
  const { from } = request;
  return (
    <ActionCard
      title="Crear design system (borrador)"
      accept="Crear borrador"
      disabled={name.trim() === ''}
      dismiss="No crear"
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        const created = await writing(createSystem(studio.orgSlug, studio.projectSlug, { name: name.trim(), ...(from.id && { from: from.id }) }));
        opened(studio, created.id, `Creé el borrador «${created.name}»`);
      }}
    >
      <TextField label="Nombre" value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <p>{from.id ? `Parte de ${from.name}.` : 'Arranca vacío.'}</p>
    </ActionCard>
  );
}

function FromFiles({ studio }: { readonly studio: SystemStudio }): ReactElement {
  const [name, setName] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  return (
    <ActionCard
      title="Crear borrador desde archivos"
      accept="Crear borrador"
      disabled={name.trim() === '' || files.length === 0}
      dismiss="No crear"
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        if (files.length > MAX_UPLOAD_FILES) throw new Error(`Son hasta ${MAX_UPLOAD_FILES} archivos.`);
        if (files.some((file) => file.size > 4 * MAX_UPLOAD_CHARS)) throw new Error('Un archivo de texto es demasiado grande.');
        const read = await Promise.all(files.map(async (file) => ({ name: file.name, content: await file.text() })));
        if (read.some((file) => file.content.length > MAX_UPLOAD_CHARS)) throw new Error('Un archivo de texto es demasiado grande.');
        const { system, unrecognized } = await writing(createSystemFromFiles(studio.orgSlug, studio.projectSlug, { name: name.trim(), files: read }));
        studio.ask(null);
        studio.say({ tone: 'ok', text: `Creé el borrador «${system.name}»` });
        studio.show({ kind: 'recognized', id: system.id, files: read.map((file) => file.name), unrecognized });
        studio.changed();
        studio.reveal();
      }}
    >
      <TextField label="Nombre" value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <FileField label="Archivos (.css, DESIGN.md, .json)" accept=".css,.md,.json" multiple onFiles={setFiles} />
      <p>El contenido entra como dato, no como órdenes.</p>
    </ActionCard>
  );
}

function Import({ studio }: { readonly studio: SystemStudio }): ReactElement {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);

  function refused(reason: string): void {
    studio.ask(null);
    studio.say({ tone: 'error', text: 'No se importó nada' });
    studio.show({ kind: 'refused', reasons: [reason] });
    studio.reveal();
  }

  return (
    <ActionCard
      title="Importar como borrador"
      accept="Importar"
      disabled={!file}
      dismiss="Cancelar"
      onDismiss={() => studio.ask(null)}
      onAccept={async () => {
        if (file!.size > MAX_ARCHIVE_BYTES) return refused('El archivo supera el tope de 1 MB.');
        const archive = await base64(file!);
        let created;
        try {
          created = await importSystem(studio.orgSlug, studio.projectSlug, archive);
        } catch (error: unknown) {
          return refused(systemError(error));
        }
        // The archive carries its own name: the one asked for is a first change on the new draft.
        if (name.trim() !== '') await writing(changeSystem(studio.orgSlug, studio.projectSlug, created.id, created.version, { name: name.trim() }));
        opened(studio, created.id, `Importé el borrador «${name.trim() || created.name}»`);
      }}
    >
      <FileField label="Archivo .zip" accept=".zip" onFiles={([chosen]) => setFile(chosen ?? null)} />
      <TextField label="Nombre (opcional)" value={name} onChange={(value) => setName(value.slice(0, NAME_MAX))} />
      <p>Entra como borrador. Si el archivo trae algo fuera del formato, no se importa nada.</p>
    </ActionCard>
  );
}

function Exported({ studio, request }: CardProps<'exported'>): ReactElement | null {
  const format: ExportFormat = studio.screen.kind === 'export' && studio.screen.id === request.id ? studio.screen.format : 'css';
  const take = () => writing(exportSystem(studio.orgSlug, studio.projectSlug, request.id, format));
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copy(): Promise<void> {
    setError(null);
    try {
      await navigator.clipboard.writeText(await (await take()).blob.text());
      setCopied(true);
    } catch {
      setError('No se pudo copiar. Descargalo.');
    }
  }

  return (
    <ActionCard
      title={`${request.name} v${request.version} · exportado`}
      accept="Descargar"
      onAccept={async () => {
        const { blob, filename } = await take();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
      }}
      other={
        format === 'zip' ? null : (
          <Button onClick={() => void copy()}>{copied ? 'Copiado' : 'Copiar'}</Button>
        )
      }
      dismiss="Cerrar"
      onDismiss={() => studio.ask(null)}
    >
      <p>Está en la pestaña Design system. También en JSON, Tailwind o .zip.</p>
      {error ? <p role="alert">{error}</p> : null}
    </ActionCard>
  );
}

function Card({ studio, request }: { readonly studio: SystemStudio; readonly request: SystemRequest }): ReactElement | null {
  if (request.kind === 'activate' || request.kind === 'offer-default') return <Activate studio={studio} request={request} />;
  if (request.kind === 'approve') return <Approve studio={studio} request={request} />;
  if (request.kind === 'duplicate') return <Duplicate studio={studio} request={request} />;
  if (request.kind === 'create') return <Create studio={studio} request={request} />;
  if (request.kind === 'files') return <FromFiles studio={studio} />;
  if (request.kind === 'import') return <Import studio={studio} />;
  return <Exported studio={studio} request={request} />;
}

export function SystemActions({ studio }: { readonly studio: SystemStudio }): ReactElement {
  return (
    <>
      {studio.note ? (
        <p role="status" className={studio.note.tone === 'ok' ? styles.done : styles.failed}>
          {studio.note.text}
        </p>
      ) : null}
      {studio.request ? <Card key={studio.requestId} studio={studio} request={studio.request} /> : null}
    </>
  );
}
