/** Takes the «Design system» tab where the conversation says: what a tool showed, or what a card is about. */
import { useEffect, useRef } from 'react';
import type { ConstruirCard } from '@prdm/contracts';
import type { ConstruirState } from '../turn-reducer.js';
import type { SystemStudio } from './use-system-studio.js';

/** Screens that only exist while the card that asked for them does. */
const OF_A_CARD = new Set(['creating', 'recognized', 'preview', 'refused']);

export function useSystemCanvas(studio: SystemStudio, state: Pick<ConstruirState, 'systemView' | 'card'>, open: () => void): void {
  const card: ConstruirCard | null = state.card;
  const proposal = card?.kind === 'confirm' && card.action === 'design_system' ? card : null;
  const had = useRef(false);

  useEffect(() => {
    const view = state.systemView?.view;
    if (!view) return;
    studio.changed();
    if (view.view === 'catalog') studio.show({ kind: 'catalog', query: view.query });
    if (view.view === 'system') studio.show({ kind: 'editor', id: view.id, name: view.name });
    if (view.view === 'history') {
      studio.show({ kind: 'history', id: view.id, newer: view.newer });
      if (view.approved && studio.canApprove) studio.ask({ kind: 'offer-default', id: view.id, name: view.name });
    }
    if (view.view === 'export') {
      studio.show({ kind: 'export', id: view.id, format: view.format });
      studio.ask({ kind: 'exported', id: view.id, name: view.name, version: view.version });
    }
    open();
  }, [state.systemView?.at]);

  useEffect(() => {
    if (!proposal) {
      if (!had.current) return;
      had.current = false;
      studio.changed();
      if (OF_A_CARD.has(studio.screen.kind)) studio.show({ kind: 'catalog' });
      return;
    }
    had.current = true;
    const { change, title } = proposal;
    if (change.operation === 'approve') studio.show({ kind: 'history', id: change.systemId });
    else if (change.operation === 'edit') studio.show({ kind: 'editor', id: change.systemId, name: title });
    else if (change.operation === 'duplicate') studio.show({ kind: 'editor', id: change.systemId, name: title });
    else if (change.operation === 'activate') studio.show({ kind: 'catalog' });
    else studio.show({ kind: 'creating' });
    open();
  }, [proposal?.id]);
}
