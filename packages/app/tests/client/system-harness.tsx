/** The «Design system» tab and the cards of its conversation, over a faked API. */
import { render } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import { vi } from 'vitest';
import type { DesignSystemDocument, PermissionSubject } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as api from '../../src/api/design-system.js';
import { SystemActions } from '../../src/routes/construir/system/SystemActions.js';
import { SystemPane } from '../../src/routes/construir/system/SystemPane.js';
import { useSystemStudio, type SystemScreen } from '../../src/routes/construir/system/use-system-studio.js';

export const ADMIN: PermissionSubject = { orgRole: 'member', projectRole: 'admin' };
export const EDITOR: PermissionSubject = { orgRole: 'member', projectRole: 'editor' };
export const VIEWER: PermissionSubject = { orgRole: 'member', projectRole: 'viewer' };

export const DOCUMENT: DesignSystemDocument = {
  name: 'Portal',
  category: 'Marketing',
  rules: 'Reglas',
  voice: 'Directa.',
  imageRules: 'Sin fotos.',
  tokens: {
    color: { light: { '--bg': '#FFFFFF', '--text': '#17191C', '--warning': '#F5C400' }, dark: { '--bg': '#17191C', '--text': '#E9ECEB' } },
    typography: { '--font-sans': 'Archivo, sans-serif', '--text-xl': '1.75rem' },
    spacing: { '--space-4': '1rem' },
    radius: { '--radius-input': '4px' },
    shadow: { '--shadow': '0 1px 2px #000000' },
  },
  components: [{ name: 'button', description: 'Botón', markup: '<button>Guardar</button>' }],
};

export const summary = (over: Partial<api.SystemSummary> = {}): api.SystemSummary => ({
  id: 'own',
  name: 'Portal',
  category: 'Marketing',
  theme: '',
  swatches: ['#17191C'],
  source: 'project',
  status: 'draft',
  version: 2,
  ...over,
});

export const detail = (over: Partial<api.SystemDetail> = {}): api.SystemDetail => ({
  id: 'own',
  name: 'Portal',
  source: 'project',
  status: 'draft',
  version: 2,
  approvedVersion: null,
  document: DOCUMENT,
  ...over,
});

export function fakeApi() {
  const shipped = summary({ id: 'centurion', name: 'Centurion', category: 'Producto', source: 'shipped', status: 'approved', version: 1 });
  return {
    list: vi.spyOn(api, 'listSystems').mockResolvedValue({ systems: [shipped, summary()], categories: ['Marketing', 'Producto'], activeId: 'centurion' }),
    get: vi.spyOn(api, 'getSystem').mockResolvedValue(detail()),
    preview: vi.spyOn(api, 'previewSystem').mockResolvedValue({ url: 'https://preview.example.test/s/token' }),
    activate: vi.spyOn(api, 'activateSystem').mockResolvedValue(),
    create: vi.spyOn(api, 'createSystem').mockResolvedValue(detail({ id: 'new', name: 'Nuevo', version: 1 })),
    change: vi.spyOn(api, 'changeSystem').mockResolvedValue(detail({ version: 3 })),
    versions: vi.spyOn(api, 'listSystemVersions').mockResolvedValue([
      { version: 2, createdBy: 'u1', createdAt: '2026-12-28T10:00:00Z', approvedBy: null, approvedAt: null },
      { version: 1, createdBy: 'u2', createdAt: '2026-12-27T10:00:00Z', approvedBy: null, approvedAt: null },
    ]),
    undo: vi.spyOn(api, 'undoSystem').mockResolvedValue(detail({ version: 3 })),
    approve: vi.spyOn(api, 'approveSystem').mockResolvedValue(detail({ status: 'approved', approvedVersion: 2 })),
    export: vi.spyOn(api, 'exportSystem').mockResolvedValue({ filename: 'portal.tokens.css', blob: new Blob([':root {}']) }),
    import: vi.spyOn(api, 'importSystem').mockResolvedValue(detail({ id: 'new', name: 'Traído', version: 1 })),
    files: vi.spyOn(api, 'createSystemFromFiles').mockResolvedValue({ system: detail({ id: 'new', version: 1 }), unrecognized: ['tokens.css: --hero'] }),
    session: vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana' } }),
  };
}

function Screen({ subject, start }: { readonly subject: PermissionSubject; readonly start?: SystemScreen }): ReactElement {
  const studio = useSystemStudio('acme', 'web', subject);
  useEffect(() => {
    if (start) studio.show(start);
  }, []);
  return (
    <>
      <SystemActions studio={studio} />
      <SystemPane studio={studio} />
    </>
  );
}

export const renderSystems = (subject: PermissionSubject = ADMIN, start?: SystemScreen) => render(<Screen subject={subject} start={start} />);
