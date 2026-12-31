/**
 * WO-1033 (SDD-154 F5-12, canvas `Construir-Catalogo.dc.html`): each card says its state and why it is not
 * offered; search, type filter, empty and error.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '@prdm/contracts';
import { ApiClientError } from '../../src/api/api-client-error.js';
import * as api from '../../src/api/catalog.js';
import { setLocale } from '../../src/i18n/locale.js';
import { CatalogList } from '../../src/routes/construir/catalog/CatalogList.js';

const entry = (over: Partial<CatalogEntry>): CatalogEntry => ({ id: 'a', type: 'skill', name: 'Panel', when: 'Cifras', kinds: [], tools: [], status: 'ready', reason: null, origin: 'own', ...over });
const PANEL = entry({});
const VIDEO = entry({ id: 'v', type: 'prompt', name: 'Video de portada', when: '', tools: ['generar video'], status: 'needs_provider', reason: 'No hay proveedor de video.' });

afterEach(() => vi.restoreAllMocks());
const show = () => render(<CatalogList orgSlug="acme" projectSlug="web" />);
const names = () => screen.getAllByRole('listitem').map((item) => item.textContent);

describe('CatalogList (WO-1033)', () => {
  it('lists every card with its type and state, and filters by type', async () => {
    vi.spyOn(api, 'getCatalog').mockResolvedValue({ entries: [PANEL, VIDEO] });
    show();
    await screen.findByText('Panel');
    expect(names()).toEqual([expect.stringContaining('Skill · CifrasListaVer'), expect.stringContaining('PromptRequiere proveedor externoVer')]);
    await userEvent.click(screen.getByRole('radio', { name: 'Prompts' }));
    expect(names()).toHaveLength(1);
  });

  it('a search that only finds what is not offered says so, and shows it on request', async () => {
    vi.spyOn(api, 'getCatalog').mockResolvedValue({ entries: [PANEL, VIDEO] });
    show();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Buscar en el catálogo' }).catch(() => screen.findByRole('searchbox', { name: 'Buscar en el catálogo' })), 'video');
    expect(screen.getByText('Nada con «video» entre las listas')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Ver no disponibles' }));
    expect(names()).toHaveLength(1);
  });

  it('opens a card with the reason it is not offered', async () => {
    vi.spyOn(api, 'getCatalog').mockResolvedValue({ entries: [VIDEO] });
    const detail = vi.spyOn(api, 'getCatalogDetail').mockResolvedValue({ entry: VIDEO, note: 'Del origen, sin adaptar.', attribution: { author: 'Ana', license: 'CC-BY-4.0', source: 'x' } });
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Ver Video de portada' }));
    expect(await screen.findByText('No hay proveedor de video.')).toBeTruthy();
    expect(screen.getByText('Herramientas que pide: generar video')).toBeTruthy();
    expect(screen.getByText(/CC-BY-4.0/)).toBeTruthy();
    expect(detail).toHaveBeenCalledWith('acme', 'web', 'prompt', 'v');
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(await screen.findByRole('listitem')).toBeTruthy();
  });

  it('says there is nothing, and offers to try again when it cannot be read', async () => {
    vi.spyOn(api, 'getCatalog').mockRejectedValueOnce(new ApiClientError(500, 'unknown', 'boom')).mockResolvedValueOnce({ entries: [] });
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Todavía no hay fichas')).toBeTruthy();
  });

  it('searches what the row shows in the language of the person (WO-1385)', async () => {
    setLocale('en');
    vi.spyOn(api, 'getCatalog').mockResolvedValue({ entries: [PANEL, VIDEO] });
    show();
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Search the catalog' }).catch(() => screen.findByRole('textbox', { name: 'Search the catalog' })), 'external provider');
    await userEvent.click(screen.getByRole('button', { name: 'Show unavailable' }));
    expect(names()).toEqual([expect.stringContaining('PromptNeeds an external providerView')]);
    setLocale('es');
  });
});
