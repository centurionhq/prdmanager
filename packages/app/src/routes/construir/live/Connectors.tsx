/**
 * The «Datos» tab (SDD-156, PRD-046 R18.4; canvas `Construir-Vivo-Datos`): the sources a design can bind and,
 * for an administrator, their form. The credential is typed here and nowhere else, and never comes back.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { createConnectorSchema, DATA_LIMITS, type Connector } from '@prdm/contracts';
import { ApiClientError } from '../../../api/api-client-error.js';
import { listConnectors, saveConnector, testConnector } from '../../../api/connectors.js';
import { Button, SelectField, TextField } from '../../../components/index.js';
import { errorMessage } from '../../../api/error-message.js';
import { useLoad } from '../use-load.js';
import styles from './live.module.css';
import { ago, hourOf } from './when.js';

const INTERVALS = [
  ['60', 'cada 1 minuto'],
  ['300', 'cada 5 minutos'],
  ['900', 'cada 15 minutos'],
  ['3600', 'cada hora'],
  ['86400', 'cada día'],
] as const;

const REFUSALS: Readonly<Record<string, string>> = {
  destination_not_allowed: 'Destino rechazado: no está en la lista. No se hizo la petición.',
  credentials_disabled: 'No se pueden guardar credenciales: falta la clave de cifrado en el servidor.',
  credential_required_for_new_host: 'Cambiaste el destino: volvé a cargar la credencial.',
};

const STATUS = { ok: 'Responde', down: 'Caída', unknown: 'Sin probar' } as const;

function detail(source: Connector): string {
  if (source.kind === 'internal') return 'Interna · sin credenciales ni red';
  const at = source.lastFailureAt ? ` · falló ${hourOf(source.lastFailureAt)}` : source.lastSuccessAt ? ` · ${ago(source.lastSuccessAt)}` : '';
  return `HTTP JSON · ${source.host}${at}`;
}

interface Target {
  readonly orgSlug: string;
  readonly projectSlug: string;
}

function SourceForm({ orgSlug, projectSlug, source, credentialsEnabled, onDone }: Target & { readonly source: Connector | null; readonly credentialsEnabled: boolean; readonly onDone: () => void }): ReactElement {
  const [name, setName] = useState(source?.name ?? '');
  const [url, setUrl] = useState(source?.url ?? '');
  const [credential, setCredential] = useState('');
  const [interval, setInterval] = useState(String(source?.minIntervalSeconds ?? DATA_LIMITS.defaultIntervalSeconds));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage((error instanceof ApiClientError && REFUSALS[error.message]) || errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent): void {
    event.preventDefault();
    const input = createConnectorSchema.safeParse({ name, url, minIntervalSeconds: Number(interval), ...(credential ? { credential } : {}) });
    if (!input.success) return setMessage('Revisá el nombre, la dirección (https, sin usuario) y la credencial (sin espacios).');
    void run(async () => {
      await saveConnector(orgSlug, projectSlug, input.data, source?.id);
      setCredential('');
      onDone();
    });
  }

  const probe = () =>
    void run(async () => {
      const { connector, asked, retryAt } = await testConnector(orgSlug, projectSlug, source!.id);
      if (!asked && retryAt) setMessage(`Se actualizó hace poco. Probá a las ${hourOf(retryAt)}.`);
      else setMessage(connector.status === 'ok' ? 'Responde.' : 'Caída: no respondió con JSON.');
    });

  const stored = source?.hasCredential ? 'Guardada · no se puede volver a ver. ' : '';
  return (
    <form className={styles.form} onSubmit={save} aria-label="Fuente HTTP JSON">
      <h3>Fuente HTTP JSON</h3>
      <TextField label="Nombre" value={name} onChange={setName} required />
      <TextField label="Dirección (GET, https)" value={url} onChange={setUrl} required />
      <TextField label="Credencial" type="password" value={credential} onChange={setCredential} disabled={!credentialsEnabled} hint={credentialsEnabled ? `${stored}Se cifra en el servidor. Nunca se escribe en el chat.` : REFUSALS.credentials_disabled} />
      <SelectField label="Actualizar como máximo" value={interval} options={INTERVALS.map(([value, label]) => ({ value, label }))} onChange={setInterval} />
      {message ? <p role="status">{message}</p> : null}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={busy}>
          Guardar
        </Button>
        {source ? (
          <Button disabled={busy} onClick={probe}>
            Probar
          </Button>
        ) : null}
        <Button variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

export function Connectors({ orgSlug, projectSlug }: Target): ReactElement {
  const [version, setVersion] = useState(0);
  const loaded = useLoad(`${orgSlug}/${projectSlug}/${version}`, () => listConnectors(orgSlug, projectSlug));
  /** `null`: no form; `'new'`: a new source; otherwise the one being edited. */
  const [editing, setEditing] = useState<string | null>(null);
  const data = loaded.data;
  if (!data) return loaded.error ? <p role="alert">{errorMessage(loaded.error)}</p> : <p className={styles.note}>Cargando fuentes…</p>;
  const source = data.connectors.find((candidate) => candidate.id === editing) ?? null;

  return (
    <section aria-label="Fuentes de datos" className={styles.panel}>
      <div className={styles.head}>
        <h2>Fuentes de datos</h2>
        {data.canManage ? (
          <Button size="sm" disabled={!data.httpEnabled} onClick={() => setEditing('new')}>
            Agregar
          </Button>
        ) : null}
      </div>
      <p className={styles.warning}>Quien pueda ver un diseño conectado ve sus datos, aunque no tenga acceso a la fuente.</p>
      {data.httpEnabled ? null : <p className={styles.note}>Las fuentes HTTP están deshabilitadas: no hay destinos permitidos en el servidor.</p>}
      <ul className={styles.list}>
        {data.connectors.map((row) => (
          <li key={row.id} className={styles.row}>
            <div>
              <p className={styles.line}>{row.name}</p>
              <p className={styles.note}>{detail(row)}</p>
            </div>
            <span className={styles[row.status]}>{STATUS[row.status]}</span>
            {data.canManage && row.kind === 'http_json' ? (
              <Button size="sm" aria-label={`Editar «${row.name}»`} onClick={() => setEditing(row.id)}>
                Editar
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {data.canManage && editing !== null ? (
        <SourceForm
          key={editing}
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          source={source}
          credentialsEnabled={data.credentialsEnabled}
          onDone={() => {
            setEditing(null);
            setVersion((n) => n + 1);
          }}
        />
      ) : null}
    </section>
  );
}
