// @vitest-environment jsdom
/** The cards the agent leaves about a design system (WO-1012, WO-1014): the click is what writes. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { DesignSystemCard, PermissionSubject } from '@prdm/contracts';
import * as api from '../../src/api/design-system.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { SystemCard } from '../../src/routes/construir/system/SystemCard.js';
import { SystemPane } from '../../src/routes/construir/system/SystemPane.js';
import { useSystemStudio } from '../../src/routes/construir/system/use-system-studio.js';
import { ADMIN, DOCUMENT, EDITOR, fakeApi } from './system-harness.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SYSTEM = '0b0e5c1e-4a3b-4c55-9d5e-2f6a1d3c9b11';
const card = (change: DesignSystemCard['change'], title = 'Portal'): DesignSystemCard => ({ id: 'c1', kind: 'confirm', action: 'design_system', title, change });

function Screen({ subject, proposed, files, onAnswer }: { readonly subject: PermissionSubject; readonly proposed: DesignSystemCard; readonly files: readonly File[]; readonly onAnswer: (answer: unknown) => void }): ReactElement {
  const studio = useSystemStudio('acme', 'web', subject);
  return (
    <>
      <SystemCard card={proposed} studio={studio} files={files} onAnswer={onAnswer} />
      <SystemPane studio={studio} />
    </>
  );
}

function show(change: DesignSystemCard['change'], options: { subject?: PermissionSubject; files?: File[]; title?: string } = {}) {
  const onAnswer = vi.fn();
  fakeApi();
  render(<Screen subject={options.subject ?? ADMIN} proposed={card(change, options.title)} files={options.files ?? []} onAnswer={onAnswer} />);
  return onAnswer;
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const answered = (extra: object = {}) => ({ cardId: 'c1', kind: 'confirm', confirmed: true, ...extra });
const file = (name: string, content: string) => new File([content], name);

describe('SystemCard', () => {
  it('creates with the name the person leaves, and can be declined', () => {
    const onAnswer = show({ operation: 'create', from: { id: 'centurion', name: 'Centurion' } }, { title: 'Portal' });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Portal de clientes' } });
    press('Crear borrador');
    expect(onAnswer).toHaveBeenCalledWith(answered({ name: 'Portal de clientes' }));
    press('No crear');
    expect(onAnswer).toHaveBeenLastCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: false });
  });

  it('shows every proposed value before a new system is created', () => {
    show({ operation: 'create', changes: { name: 'Ignorado', rules: 'Botones siempre rojos', color: { light: { '--primary': '#7A5A00' } } } });
    const values = screen.getByRole('list', { name: 'Valores propuestos' }).textContent;
    expect(values).toContain('Botones siempre rojos');
    expect(values).toContain('#7A5A00');
    // The name is the one in the field: a proposed one is not what gets written.
    expect(values).not.toContain('Ignorado');
  });

  it('shows every proposed value before an edit is saved', () => {
    const onAnswer = show({ operation: 'edit', systemId: SYSTEM, version: 2, changes: { color: { light: { '--primary': '#7A5A00' } } } });
    expect(screen.getByRole('list', { name: 'Valores propuestos' }).textContent).toContain('#7A5A00');
    press('Guardar versión');
    expect(onAnswer).toHaveBeenCalledWith(answered());
  });

  it('offers a draft copy of an approved system', async () => {
    const onAnswer = show({ operation: 'duplicate', systemId: 'centurion' }, { title: 'Centurion' });
    await screen.findByText('Centurion está aprobado');
    press('Duplicar como borrador');
    expect(onAnswer).toHaveBeenCalledWith(answered());
  });

  it('lets an admin approve after repeating the contrast warnings', async () => {
    const onAnswer = show({ operation: 'approve', systemId: 'own', version: 2 });
    await screen.findByText(/no alcanza contraste AA/i);
    press('Aprobar');
    expect(onAnswer).toHaveBeenCalledWith(answered());
  });

  it('does not let anyone else approve', () => {
    show({ operation: 'approve', systemId: 'own', version: 2 }, { subject: EDITOR });
    expect(screen.getByText('No podés aprobar')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Aprobar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not offer a default the server would refuse: a shipped one over a project one asks for an admin', () => {
    show({ operation: 'activate', systemId: 'mono', adminOnly: true }, { subject: EDITOR, title: 'Mono' });
    expect((screen.getByRole('button', { name: 'Fijar por defecto' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/lo tiene que fijar un administrador/)).toBeDefined();
  });

  it('lets an editor take a shipped default when no admin is needed', () => {
    const onAnswer = show({ operation: 'activate', systemId: 'mono', adminOnly: false }, { subject: EDITOR, title: 'Mono' });
    press('Fijar por defecto');
    expect(onAnswer).toHaveBeenCalledWith(answered());
  });

  it('says what was recognized in the attached files before creating, and sends them only then', async () => {
    const reading = { name: 'variables.css', recognized: true, colors: 18, typography: 0, spacing: 6, radius: 0, shadow: 0, prose: false, ignored: [] };
    const analyze = vi.spyOn(api, 'analyzeFiles').mockResolvedValue({ readings: [reading], document: DOCUMENT });
    const onAnswer = show({ operation: 'from_files' }, { files: [file('variables.css', ':root { --bg: #fff; }')] });
    await screen.findByText('Lo reconocido');
    expect(screen.getAllByText(/18 colores, 6 espaciados/).length).toBeGreaterThan(0);
    expect(analyze).toHaveBeenCalledWith('acme', 'web', 'Portal', [{ name: 'variables.css', content: ':root { --bg: #fff; }' }]);
    press('Crear borrador');
    expect(onAnswer).toHaveBeenCalledWith(answered({ files: [{ name: 'variables.css', content: ':root { --bg: #fff; }' }] }));
  });

  it('says what it will read of a site, and creates under the name left in the field only on the click', () => {
    const onAnswer = show({ operation: 'from_source', request: { source: 'url', url: 'https://acme.test/' } });
    expect(screen.getByText('https://acme.test/')).toBeDefined();
    expect(screen.getByText(/queda como borrador/)).toBeDefined();
    expect(onAnswer).not.toHaveBeenCalled();
    press('Crear borrador');
    expect(onAnswer).toHaveBeenCalledWith(answered({ name: 'Portal' }));
  });

  it('lists the files it will read of a repository', () => {
    show({ operation: 'from_source', request: { source: 'repository', repository: 'acme/web', paths: ['src/tokens.css', 'DESIGN.md'] } });
    expect(screen.getByText('acme/web')).toBeDefined();
    expect(screen.getByRole('list', { name: 'Archivos a leer' }).textContent).toBe('src/tokens.cssDESIGN.md');
    expect(screen.getByText(/No se clona ni se ejecuta nada/)).toBeDefined();
  });

  it('asks for the files when none are attached', () => {
    show({ operation: 'from_files' });
    expect(screen.getByText(/Adjuntá CSS de variables/)).toBeDefined();
    expect((screen.getByRole('button', { name: 'Crear borrador' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('imports under the name typed, and only one time', async () => {
    vi.spyOn(api, 'analyzeArchive').mockResolvedValue(DOCUMENT);
    const onAnswer = show({ operation: 'import' }, { files: [file('portal.zip', 'PK')] });
    await screen.findByText('Vista previa del archivo');
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Traído' } });
    press('Importar');
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(answered({ archive: btoa('PK'), name: 'Traído' }));
  });

  it('lists why a hostile archive imports nothing', async () => {
    vi.spyOn(api, 'analyzeArchive').mockRejectedValue(new ApiClientError(400, 'validation_error', 'the archive has no design-system.json'));
    show({ operation: 'import' }, { files: [file('portal.zip', 'PK')] });
    await waitFor(() => expect(screen.getByText('No se importó nada')).toBeDefined());
    expect(screen.getByText('Motivos')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Importar' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
