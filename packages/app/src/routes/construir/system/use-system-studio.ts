/**
 * What the «Design system» tab shows (SDD-153, canvas `Construir-Sistema*.dc.html`). The conversation says what
 * to put there; its own cards (`SystemCard`, `SystemActions`) are in the thread. It lives above both.
 */
import { useState } from 'react';
import { can, type DesignSystemDocument, type PermissionSubject } from '@prdm/contracts';
import type { ExportFormat, FileReading } from '../../../api/design-system.js';

export type SystemScreen =
  | { readonly kind: 'catalog'; readonly query?: string }
  | { readonly kind: 'editor'; readonly id: string; readonly name: string }
  | { readonly kind: 'history'; readonly id: string; readonly newer?: number }
  | { readonly kind: 'export'; readonly id: string; readonly format: ExportFormat }
  /** A card to create is waiting: there is nothing to show of it yet. */
  | { readonly kind: 'creating' }
  | { readonly kind: 'recognized'; readonly files: readonly FileReading[] }
  | { readonly kind: 'preview'; readonly document: DesignSystemDocument }
  | { readonly kind: 'refused'; readonly reasons: readonly string[] };

interface Named {
  readonly id: string;
  readonly name: string;
}

/** What the screen itself offers in the thread, after something was done. */
export type SystemRequest = ({ readonly kind: 'offer-default' } & Named) | ({ readonly kind: 'exported'; readonly version: number } & Named);

export interface SystemNote {
  readonly tone: 'ok' | 'error';
  readonly text: string;
}

export interface SystemStudio {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly canEdit: boolean;
  /** Approving, and choosing a system of the project, are the admin's. */
  readonly canApprove: boolean;
  readonly screen: SystemScreen;
  readonly show: (screen: SystemScreen) => void;
  readonly request: SystemRequest | null;
  /** Tells one request from the next, so its card starts clean. */
  readonly requestId: number;
  readonly ask: (request: SystemRequest | null) => void;
  readonly note: SystemNote | null;
  readonly say: (note: SystemNote | null) => void;
  /** Grows with every write: what was read before it is read again. */
  readonly revision: number;
  readonly changed: () => void;
}

export function useSystemStudio(orgSlug: string, projectSlug: string, subject: PermissionSubject): SystemStudio {
  const [screen, setScreen] = useState<SystemScreen>({ kind: 'catalog' });
  const [asked, setAsked] = useState<{ request: SystemRequest | null; id: number }>({ request: null, id: 0 });
  const [note, say] = useState<SystemNote | null>(null);
  const [revision, setRevision] = useState(0);

  return {
    orgSlug,
    projectSlug,
    canEdit: can(subject, 'edit_document'),
    canApprove: can(subject, 'manage_project_settings'),
    screen,
    show: setScreen,
    request: asked.request,
    requestId: asked.id,
    ask: (request) => {
      say(null);
      setAsked((last) => ({ request, id: last.id + 1 }));
    },
    note,
    say,
    revision,
    changed: () => setRevision((n) => n + 1),
  };
}
