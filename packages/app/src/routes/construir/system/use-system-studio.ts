/**
 * What the «Design system» tab shows and what the conversation asks to confirm about it (SDD-153, canvas
 * `Construir-Sistema*.dc.html`). The tab and the chat are two places of one screen, so this lives above both.
 */
import { useState } from 'react';
import { can, type PermissionSubject } from '@prdm/contracts';
import type { ExportFormat } from '../../../api/design-system.js';

export type SystemScreen =
  | { readonly kind: 'catalog' }
  | { readonly kind: 'editor'; readonly id: string }
  | { readonly kind: 'history'; readonly id: string; readonly newer?: number }
  | { readonly kind: 'export'; readonly id: string; readonly format: ExportFormat }
  | { readonly kind: 'refused'; readonly reasons: readonly string[] }
  | { readonly kind: 'recognized'; readonly id: string; readonly files: readonly string[]; readonly unrecognized: readonly string[] };

interface Named {
  readonly id: string;
  readonly name: string;
}

export type SystemRequest =
  | ({ readonly kind: 'activate' } & Named)
  | ({ readonly kind: 'offer-default' } & Named)
  | ({ readonly kind: 'duplicate' } & Named)
  | ({ readonly kind: 'approve'; readonly version: number; readonly warnings: readonly string[] } & Named)
  | ({ readonly kind: 'exported'; readonly version: number } & Named)
  | { readonly kind: 'create'; readonly from: Named }
  | { readonly kind: 'files' }
  | { readonly kind: 'import' };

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
  /** Grows when a confirmed card left something to look at in the canvas. */
  readonly canvasRequest: number;
  readonly reveal: () => void;
}

export function useSystemStudio(orgSlug: string, projectSlug: string, subject: PermissionSubject): SystemStudio {
  const [screen, setScreen] = useState<SystemScreen>({ kind: 'catalog' });
  const [asked, setAsked] = useState<{ request: SystemRequest | null; id: number }>({ request: null, id: 0 });
  const [note, say] = useState<SystemNote | null>(null);
  const [revision, setRevision] = useState(0);
  const [canvasRequest, setCanvasRequest] = useState(0);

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
    canvasRequest,
    reveal: () => setCanvasRequest((n) => n + 1),
  };
}
