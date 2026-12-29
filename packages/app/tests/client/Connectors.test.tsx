/** WO-1104 (SDD-156): the sources of live data, their form, and how fresh a board says it is. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error';
import * as api from '../../src/api/connectors';
import { Connectors } from '../../src/routes/construir/live/Connectors';
import { DataStatus } from '../../src/routes/construir/live/DataStatus';

vi.mock('../../src/api/connectors', () => ({ listConnectors: vi.fn(), saveConnector: vi.fn(), testConnector: vi.fn(), designData: vi.fn() }));

const base = { key: 'k', hasCredential: false, minIntervalSeconds: 300, lastSuccessAt: null, lastFailureAt: null };
const INTERNAL = { ...base, id: 'proyecto', key: 'proyecto', name: 'Métricas del proyecto', kind: 'internal' as const, host: null, url: null, status: 'ok' as const };
const HTTP = { ...base, id: 'c1', key: 'tickets', name: 'Tickets', kind: 'http_json' as const, host: 'api.example.com', url: 'https://api.example.com/t', hasCredential: true, status: 'down' as const, lastFailureAt: new Date().toISOString() };
const list = (canManage: boolean, more: Partial<api.ConnectorList> = {}) => ({ connectors: [INTERNAL, HTTP], canManage, httpEnabled: true, credentialsEnabled: true, ...more });

beforeEach(() => vi.clearAllMocks());
const show = () => render(<Connectors orgSlug="o" projectSlug="p" />);

describe('Connectors', () => {
  it('lists the sources with their state, and offers nothing to who cannot manage them', async () => {
    vi.mocked(api.listConnectors).mockResolvedValue(list(false));
    show();

    expect(await screen.findByText('Métricas del proyecto')).toBeTruthy();
    expect(screen.getByText('Interna · sin credenciales ni red')).toBeTruthy();
    expect(screen.getByText('Caída')).toBeTruthy();
    expect(screen.getByText(/ven sus datos|ve sus datos/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Agregar' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Editar/ })).toBeNull();
  });

  it('saves a new source with its credential, which goes only to the form', async () => {
    vi.mocked(api.listConnectors).mockResolvedValue(list(true));
    vi.mocked(api.saveConnector).mockResolvedValue(HTTP);
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Agregar' }));
    await userEvent.type(screen.getByLabelText('Nombre'), 'Ventas');
    await userEvent.type(screen.getByLabelText('Dirección (GET, https)'), 'https://api.example.com/v');
    const credential = screen.getByLabelText('Credencial');
    expect(credential.getAttribute('type')).toBe('password');
    await userEvent.type(credential, 'secreta');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(api.saveConnector).toHaveBeenCalledWith('o', 'p', { name: 'Ventas', url: 'https://api.example.com/v', credential: 'secreta', minIntervalSeconds: 300 }, undefined);
    await waitFor(() => expect(screen.queryByLabelText('Credencial')).toBeNull());
  });

  it('keeps a stored credential when it is not typed again, and says it cannot be seen', async () => {
    vi.mocked(api.listConnectors).mockResolvedValue(list(true));
    vi.mocked(api.saveConnector).mockResolvedValue(HTTP);
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Editar «Tickets»' }));
    expect(screen.getByText(/Guardada · no se puede volver a ver/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(api.saveConnector).toHaveBeenCalledWith('o', 'p', { name: 'Tickets', url: HTTP.url, minIntervalSeconds: 300 }, 'c1');
  });

  it('says a destination was refused without having asked it', async () => {
    vi.mocked(api.listConnectors).mockResolvedValue(list(true));
    vi.mocked(api.saveConnector).mockRejectedValue(new ApiClientError(400, 'validation_error', 'destination_not_allowed'));
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Agregar' }));
    await userEvent.type(screen.getByLabelText('Nombre'), 'Ventas');
    await userEvent.type(screen.getByLabelText('Dirección (GET, https)'), 'https://169.254.169.254/x');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Destino rechazado: no está en la lista. No se hizo la petición.')).toBeTruthy();
  });

  it('cannot add one while the server allows no destination', async () => {
    vi.mocked(api.listConnectors).mockResolvedValue(list(true, { httpEnabled: false }));
    show();

    expect(await screen.findByText(/Las fuentes HTTP están deshabilitadas/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Agregar' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('DataStatus', () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const source = (freshness: 'updated' | 'stale' | 'down', minutes = 2, name = 'Métricas del proyecto') => ({ key: freshness, name, freshness, fetchedAt: ago(minutes) });
  const status = (onRefreshed = vi.fn()) => (render(<DataStatus orgSlug="o" projectSlug="p" designId="d1" revision={1} onRefreshed={onRefreshed} />), onRefreshed);

  it('says nothing for a design without live data', async () => {
    vi.mocked(api.designData).mockResolvedValue({ sources: [] });
    status();
    await waitFor(() => expect(api.designData).toHaveBeenCalled());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says how old the data is, from which sources, and asks again', async () => {
    vi.mocked(api.designData).mockResolvedValue({ sources: [source('updated'), source('updated', 1, 'Tickets de soporte')] });
    const onRefreshed = status();

    expect(await screen.findByText('Datos actualizados hace 2 minutos.')).toBeTruthy();
    expect(screen.getByText('Fuentes: métricas del proyecto y tickets de soporte.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(api.designData).toHaveBeenLastCalledWith('o', 'p', 'd1', true);
    await waitFor(() => expect(onRefreshed).toHaveBeenCalled());
  });

  it('says old data is old and offers to retry a source that is down', async () => {
    vi.mocked(api.designData).mockResolvedValue({ sources: [source('stale', 180)] });
    status();
    expect(await screen.findByText('Datos de hace 3 horas.')).toBeTruthy();
  });

  it('names a source that is down', async () => {
    vi.mocked(api.designData).mockResolvedValue({ sources: [source('down')] });
    status();
    expect(await screen.findByText('Una fuente caída.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('says when it can be asked again if nothing was', async () => {
    vi.mocked(api.designData).mockResolvedValue({ sources: [source('updated')], retryAt: new Date(2026, 0, 1, 14, 35).toISOString() });
    status();
    await userEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText(/Probá a las 14:35\./)).toBeTruthy();
  });
});
