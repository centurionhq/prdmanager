/** WO-1017 (SDD-153): typography, spacing, radii and shadows. */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { DOCUMENT, fakeApi, renderSystems } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const open = async (category: string) => {
  renderSystems(undefined, { kind: 'editor', id: 'own', name: 'Portal' });
  await userEvent.click(await screen.findByRole('button', { name: category }));
};

describe('ScaleSection', () => {
  it('shows the radius and the shadow with a live sample', async () => {
    fakeApi();
    await open('Radios y sombras');
    const list = screen.getByRole('list', { name: 'Valores' });
    expect(list.querySelector('[style*="border-radius: 4px"]')).toBeTruthy();
    expect(list.querySelector('[style*="box-shadow"]')).toBeTruthy();
  });

  it("shows the server's refusal of a value by the field, and then saves a good one as a new version", async () => {
    const api = fakeApi();
    api.change.mockRejectedValueOnce(new ApiClientError(400, 'unknown', 'invalid request body: tokens.radius.--radius-input: not a radius value'));
    await open('Radios y sombras');
    await userEvent.click(screen.getByRole('button', { name: 'Editar radius-input' }));
    const field = screen.getByRole('textbox', { name: 'Valor' });
    await userEvent.clear(field);
    await userEvent.type(field, '4px; } body {{{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('no es un valor de radio admitido');
    expect((screen.getByRole('textbox', { name: 'Valor' }) as HTMLInputElement).value).toBe('4px; } body {');

    await userEvent.clear(screen.getByRole('textbox', { name: 'Valor' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Valor' }), '8px{Enter}');
    expect(api.change).toHaveBeenLastCalledWith('acme', 'web', 'own', 2, { tokens: { ...DOCUMENT.tokens, radius: { '--radius-input': '8px' } } });
  });
});
