/**
 * "Cerrar feature" action on `DocumentWorkbench` (SDD-007 "Documentos y flujo": "Cierre de feature: admin
 * de proyecto con confirmación explícita"; WO-143): a two-step confirmation — opening it fetches
 * `closureReadiness` so the admin reviews every check *before* confirming, and the confirm button stays
 * disabled unless it is actually ready. Closing a `collab`-origin Feature applies the status flip
 * immediately (WO-250: `status`/`closed_at`/`closed_by` are server-managed fields written straight to
 * `published_raw`, not queued in `pending_editable_patch` the way WO-139's now-superseded placeholder
 * used to).
 */
import { useState, type ReactElement } from 'react';
import type { ClosureReadiness } from '@prdm/core';
import { closeFeature, getClosureReadiness } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { FormError } from '../components/FormError.js';
import { closureCheckDetail } from './arbol/closure-check-messages.js';
import { documentoMessages } from './documento/documento.messages.js';
import formStyles from '../styles/forms.module.css';

export function CloseFeatureAction({ orgSlug, projectSlug, docId, onClosed }: { orgSlug: string; projectSlug: string; docId: string; onClosed: () => void }): ReactElement {
  const [readiness, setReadiness] = useState<ClosureReadiness | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  const t = documentoMessages();

  async function handleOpen(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      setReadiness(await getClosureReadiness(orgSlug, projectSlug, docId));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      await closeFeature(orgSlug, projectSlug, docId);
      setClosed(true);
      setReadiness(null);
      onClosed();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (closed) {
    return <p className={formStyles.success}>{t.featureClosed}</p>;
  }

  if (!readiness) {
    return (
      <button type="button" className={formStyles.secondaryButton} disabled={busy} onClick={() => void handleOpen()}>
        {t.closeFeature}
      </button>
    );
  }

  return (
    <div className={formStyles.card} role="dialog" aria-label={t.confirmClosureLabel}>
      <h3 className={formStyles.title}>{t.confirmClosureOf(docId)}</h3>
      <ul>
        {readiness.checks.map((check) => (
          <li key={check.name}>
            {check.ok ? '✓' : '✗'} {closureCheckDetail(check, docId)}
          </li>
        ))}
      </ul>
      <FormError message={error} />
      <div className={formStyles.actions}>
        <button type="button" className={formStyles.secondaryButton} disabled={busy} onClick={() => setReadiness(null)}>
          {t.cancel}
        </button>
        <button type="button" className={formStyles.primaryButton} disabled={busy || !readiness.ready} onClick={() => void handleConfirm()}>
          {t.confirmClosure}
        </button>
      </div>
    </div>
  );
}
