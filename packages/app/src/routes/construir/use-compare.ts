/**
 * «Comparar» (PRD-046 R12.2, WO-963, canvas `Construir-Lienzo-Editar.dc.html`): an earlier version of one screen
 * and the current one, as two frames side by side in place of the board. Both are only looked at.
 */
import { useState } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { requestDesignPreview } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { frameKey } from '../../components/DesignBoard/board-layout.js';
import type { BoardDesign } from '../../components/DesignBoard/DesignBoard.js';
import { useLoad } from './use-load.js';
import { designMessages } from './design.messages.js';

export interface Comparison {
  readonly designId: string;
  readonly path: string;
  readonly revision: number;
}

export interface Compared {
  readonly designs: readonly BoardDesign[];
  readonly retry: () => void;
}

export function useCompare(orgSlug: string, projectSlug: string, design: DesignProject | undefined, comparison: Comparison | null): Compared | null {
  const [tick, setTick] = useState(0);
  const key = design && comparison ? `${design.id}:${comparison.path}:${comparison.revision}:${design.revision}:${tick}` : null;
  const loaded = useLoad(key, () =>
    Promise.all(
      [comparison!.revision, design!.revision].map((revision) =>
        requestDesignPreview(orgSlug, projectSlug, design!.id, { path: comparison!.path, revision }).then(
          ({ url }) => ({ src: url, error: null }),
          (error: unknown) => ({ src: null, error: errorMessage(error) }),
        ),
      ),
    ),
  );
  if (!design || !comparison) return null;
  const addresses = loaded.dataKey === key ? loaded.data! : [];
  return {
    designs: [
      {
        // No `:`, which is what separates a design from its screen in a frame's key.
        id: `compare-${design.id}`,
        title: designMessages().comparing(design.title, comparison.revision, design.revision),
        screens: [comparison.revision, design.revision].map((revision, index) => ({ path: designMessages().screenVersion(comparison.path, revision), src: addresses[index]?.src ?? null, error: addresses[index]?.error ?? null })),
        generating: false,
      },
    ],
    retry: () => setTick((n) => n + 1),
  };
}
