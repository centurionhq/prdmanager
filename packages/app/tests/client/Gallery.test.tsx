/**
 * WO-1034 (SDD-154 F5-13): the examples are drawn in sandboxed frames from the preview origin, never as markup
 * of the app, and «Hacer uno igual» only asks.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/api/catalog.js';
import { Gallery } from '../../src/routes/construir/catalog/Gallery.js';

const TEMPLATE = { id: 'panel', type: 'template' as const, name: 'Panel de atrasos', when: '', kinds: ['dashboard' as const], tools: [], status: 'ready' as const, reason: null, origin: 'adapted' as const };

afterEach(() => vi.restoreAllMocks());

describe('Gallery (WO-1034)', () => {
  it('frames each example from its signed address, and asks before making one', async () => {
    vi.spyOn(api, 'getCatalog').mockResolvedValue({ entries: [TEMPLATE, { ...TEMPLATE, id: 's', type: 'skill', name: 'Skill' }] });
    vi.spyOn(api, 'previewTemplate').mockResolvedValue({ url: 'https://preview.example.test/t/signed' });
    const make = vi.spyOn(api, 'createFromTemplate');
    const onUse = vi.fn();
    render(<Gallery orgSlug="acme" projectSlug="web" onUse={onUse} />);
    const frame = await screen.findByTitle('Ejemplo Panel de atrasos');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('src')).toBe('https://preview.example.test/t/signed');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('srcdoc')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Hacer uno igual a Panel de atrasos' }));
    expect(onUse).toHaveBeenCalledWith({ id: 'panel', name: 'Panel de atrasos' });
    expect(make).not.toHaveBeenCalled();
  });

  it('says so when an example cannot be shown', async () => {
    vi.spyOn(api, 'getCatalog').mockResolvedValue({ entries: [TEMPLATE] });
    vi.spyOn(api, 'previewTemplate').mockRejectedValue(new Error('no preview'));
    render(<Gallery orgSlug="acme" projectSlug="web" onUse={vi.fn()} />);
    expect(await screen.findByText('No se pudo mostrar el ejemplo.')).toBeTruthy();
  });
});
