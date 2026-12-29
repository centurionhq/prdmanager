/**
 * The chat's card while an earlier version is being looked at (canvas `Construir-Lienzo-Editar.dc.html`,
 * «version_anterior»): restoring it is the person's press, and writes a new version.
 */
import type { ReactElement } from 'react';
import { ApiClientError } from '../../api/api-client-error.js';
import { restoreDesignRevision } from '../../api/design-revisions.js';
import { errorMessage } from '../../api/error-message.js';
import { ActionCard } from '../../components/ActionCard/ActionCard.js';

export interface VersionCardProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designId: string;
  /** The design's current revision, which restoring is checked against. */
  readonly current: number;
  readonly revision: number;
  readonly onLeave: () => void;
  readonly onChanged: () => void;
}

export function VersionCard({ orgSlug, projectSlug, designId, current, revision, onLeave, onChanged }: VersionCardProps): ReactElement {
  async function restore(): Promise<void> {
    try {
      await restoreDesignRevision(orgSlug, projectSlug, designId, revision, current);
    } catch (error: unknown) {
      onChanged();
      throw new Error(error instanceof ApiClientError && error.status === 409 ? 'El diseño cambió desde entonces. Mirá las versiones de nuevo.' : errorMessage(error));
    }
    onLeave();
    onChanged();
  }

  return (
    <ActionCard title={`Estás viendo la versión ${revision}`} accept="Restaurar" onAccept={restore} dismiss="Volver a la actual" onDismiss={onLeave}>
      <p>Restaurarla crea una versión nueva; no se pierde ninguna.</p>
    </ActionCard>
  );
}
