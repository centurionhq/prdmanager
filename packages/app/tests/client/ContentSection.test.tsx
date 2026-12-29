/** WO-1018 (SDD-153): components, voice and images. A component's HTML never enters the app's document. */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detail, DOCUMENT, fakeApi, renderSystems } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const HOSTILE = '<img src="x" onerror="window.pwned=1"><script>window.pwned=1</script><a href="javascript:1" id="hostile">x</a>';

const open = async (category: string) => {
  renderSystems(undefined, { kind: 'editor', id: 'own' });
  await userEvent.click(await screen.findByRole('button', { name: category }));
};

describe('ContentSection', () => {
  it("never puts a component's HTML in the document, only in the isolated frame and in a text field", async () => {
    const api = fakeApi();
    api.get.mockResolvedValue(detail({ document: { ...DOCUMENT, components: [{ name: 'evil', description: HOSTILE.slice(0, 100), markup: HOSTILE }] } }));
    await open('Componentes');
    expect((await screen.findByTitle('Vista previa aislada de «Portal»')).getAttribute('sandbox')).toBe('allow-scripts');
    await userEvent.click(screen.getByRole('button', { name: 'Editar HTML' }));
    expect((screen.getByRole('textbox', { name: 'HTML de evil' }) as HTMLTextAreaElement).value).toBe(HOSTILE);
    expect(document.querySelector('img, script, #hostile')).toBeNull();
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it('saves the HTML of one component as a new version', async () => {
    const api = fakeApi();
    await open('Componentes');
    await userEvent.click(screen.getByRole('button', { name: 'Editar HTML' }));
    const field = screen.getByRole('textbox', { name: 'HTML de button' });
    await userEvent.clear(field);
    await userEvent.type(field, '<b>Ok</b>');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    expect(api.change).toHaveBeenCalledWith('acme', 'web', 'own', 2, { components: [{ name: 'button', description: 'Botón', markup: '<b>Ok</b>' }] });
  });

  it('edits the voice and shows the image rules as text', async () => {
    const api = fakeApi();
    await open('Voz');
    await userEvent.click(screen.getByRole('button', { name: 'Editar texto' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Voz' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Voz' }), 'Seca.');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar versión' }));
    expect(api.change).toHaveBeenCalledWith('acme', 'web', 'own', 2, { voice: 'Seca.' });
    await userEvent.click(screen.getByRole('button', { name: 'Imágenes' }));
    expect(screen.getByText('Sin fotos.')).toBeTruthy();
  });

  it('only reads an approved system, and offers to duplicate it', async () => {
    const api = fakeApi();
    api.get.mockResolvedValue(detail({ status: 'approved', approvedVersion: 2 }));
    renderSystems(undefined, { kind: 'editor', id: 'own' });
    expect(await screen.findByText('Aprobado: sólo lectura.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Editar/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Duplicar como borrador' }));
    expect(screen.getByRole('form', { name: 'Portal está aprobado' })).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Duplicar como borrador' })[0]!);
    expect(api.create).toHaveBeenCalledWith('acme', 'web', { name: 'Portal (copia)', from: 'own' });
  });
});
