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
import { liveMessages } from './live.messages.js';

const INTERVALS = ['60', '300', '900', '3600', '86400'] as const;

function detail(source: Connector): string {
  const t = liveMessages();
  if (source.kind === 'internal') return t.internal;
  const at = source.lastFailureAt ? ` · ${t.failedAt(hourOf(source.lastFailureAt))}` : source.lastSuccessAt ? ` · ${ago(source.lastSuccessAt)}` : '';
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
  const t = liveMessages();

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage((error instanceof ApiClientError && t.refusals[error.message]) || errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent): void {
    event.preventDefault();
    const input = createConnectorSchema.safeParse({ name, url, minIntervalSeconds: Number(interval), ...(credential ? { credential } : {}) });
    if (!input.success) return setMessage(t.invalidSource);
    void run(async () => {
      await saveConnector(orgSlug, projectSlug, input.data, source?.id);
      setCredential('');
      onDone();
    });
  }

  const probe = () =>
    void run(async () => {
      const { connector, asked, retryAt } = await testConnector(orgSlug, projectSlug, source!.id);
      if (!asked && retryAt) setMessage(t.updatedRecently(hourOf(retryAt)));
      else setMessage(connector.status === 'ok' ? t.answers : t.notJson);
    });

  const stored = source?.hasCredential ? t.stored : '';
  return (
    <form className={styles.form} onSubmit={save} aria-label={t.source}>
      <h3>{t.source}</h3>
      <TextField label={t.name} value={name} onChange={setName} required />
      <TextField label={t.address} value={url} onChange={setUrl} required />
      <TextField label={t.credential} type="password" value={credential} onChange={setCredential} disabled={!credentialsEnabled} hint={credentialsEnabled ? t.credentialHint(stored) : t.refusals.credentials_disabled} />
      <SelectField label={t.interval} value={interval} options={INTERVALS.map((value) => ({ value, label: t.intervals[value] }))} onChange={setInterval} />
      {message ? <p role="status">{message}</p> : null}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={busy}>
          {t.save}
        </Button>
        {source ? (
          <Button disabled={busy} onClick={probe}>
            {t.test}
          </Button>
        ) : null}
        <Button variant="ghost" onClick={onDone}>
          {t.cancel}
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
  const t = liveMessages();
  if (!data) return loaded.error ? <p role="alert">{errorMessage(loaded.error)}</p> : <p className={styles.note}>{t.loading}</p>;
  const source = data.connectors.find((candidate) => candidate.id === editing) ?? null;

  return (
    <section aria-label={t.sources} className={styles.panel}>
      <div className={styles.head}>
        <h2>{t.sources}</h2>
        {data.canManage ? (
          <Button size="sm" disabled={!data.httpEnabled} onClick={() => setEditing('new')}>
            {t.add}
          </Button>
        ) : null}
      </div>
      <p className={styles.warning}>{t.whoSees}</p>
      {data.httpEnabled ? null : <p className={styles.note}>{t.httpDisabled}</p>}
      <ul className={styles.list}>
        {data.connectors.map((row) => (
          <li key={row.id} className={styles.row}>
            <div>
              <p className={styles.line}>{row.name}</p>
              <p className={styles.note}>{detail(row)}</p>
            </div>
            <span className={styles[row.status]}>{t.statuses[row.status]}</span>
            {data.canManage && row.kind === 'http_json' ? (
              <Button size="sm" aria-label={t.editSource(row.name)} onClick={() => setEditing(row.id)}>
                {t.edit}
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
