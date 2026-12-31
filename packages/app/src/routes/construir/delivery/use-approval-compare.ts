/**
 * The approved version of a design beside the current one (canvas `Construir-Entrega.dc.html`, state 10): one row
 * per screen that changed, the approved one served with the tokens it was approved with.
 */
import { useState } from 'react';
import type { DesignApprovalCompare, DesignProject } from '@prdm/contracts';
import { requestDesignPreview } from '../../../api/design.js';
import { errorMessage } from '../../../api/error-message.js';
import type { BoardDesign, BoardScreen } from '../../../components/DesignBoard/DesignBoard.js';
import { useLoad } from '../use-load.js';
import { deliveryMessages } from './delivery.messages.js';

export interface ApprovalCompared {
  readonly designs: readonly BoardDesign[];
  readonly retry: () => void;
}

export function useApprovalCompare(orgSlug: string, projectSlug: string, design: DesignProject | undefined, comparison: DesignApprovalCompare | null): ApprovalCompared | null {
  const [tick, setTick] = useState(0);
  // A removed screen may have changed nothing else: what is asked for is what exists on each side.
  const screens = comparison?.screens.filter((screen) => screen.path.endsWith('.html')) ?? [];
  const key = design && comparison ? `${design.id}:${comparison.approved}:${comparison.current}:${tick}` : null;
  const loaded = useLoad(key, () => {
    const address = (path: string, revision: number, approved: boolean) =>
      requestDesignPreview(orgSlug, projectSlug, design!.id, { path, revision, ...(approved && { approved: true as const }) }).then(
        ({ url }) => ({ src: url, error: null }),
        (error: unknown) => ({ src: null, error: errorMessage(error) }),
      );
    return Promise.all(
      screens.map(({ path, change }) =>
        Promise.all([change === 'added' ? null : address(path, comparison!.approved, true), change === 'removed' ? null : address(path, comparison!.current, false)]),
      ),
    );
  });
  if (!design || !comparison) return null;
  const addresses = loaded.dataKey === key ? loaded.data! : [];
  return {
    designs: screens.map(({ path, change }, at) => {
      const side = (index: 0 | 1, name: string, missing: string | null): BoardScreen => ({
        path: `${name} · ${path}`,
        src: addresses[at]?.[index]?.src ?? null,
        error: addresses[at]?.[index]?.error ?? null,
        ...(missing && { missing }),
      });
      return {
        // No `:`, which is what separates a design from its screen in a frame's key.
        id: `approval-${at}-${design.id}`,
        title: path,
        screens: [
          side(0, deliveryMessages().approvedSide(comparison.approved), change === 'added' ? deliveryMessages().didNotExist(comparison.approved) : null),
          side(1, deliveryMessages().currentSide(comparison.current), change === 'removed' ? deliveryMessages().removedIn(comparison.current) : null),
        ],
        generating: false,
      };
    }),
    retry: () => setTick((n) => n + 1),
  };
}
