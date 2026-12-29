/** WO-914 — one section read on its own, edited by hand or taken as the context of the next message. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ChatComposer, SectionExplorer } from '../../../src/components/index.js';

const SECTION = { title: 'El problema', content: 'Nadie se entera.' };

function renderExplorer(props: Partial<Parameters<typeof SectionExplorer>[0]> = {}) {
  const handlers = { onClose: vi.fn(), onUseAsContext: vi.fn(), onSave: vi.fn<(content: string) => boolean>(() => true) };
  render(<SectionExplorer section={SECTION} position={1} total={4} editable {...handlers} {...props} />);
  return handlers;
}

describe('SectionExplorer', () => {
  it('shows the section alone, with where it sits, and takes focus', () => {
    renderExplorer();
    expect(screen.getByRole('heading', { name: 'El problema' })).toBe(document.activeElement);
    expect(screen.getByText('Nadie se entera.')).toBeTruthy();
    expect(screen.getByText('Sección 1 de 4')).toBeTruthy();
  });

  it('goes back to the whole document and offers itself as context', async () => {
    const { onClose, onUseAsContext } = renderExplorer();
    await userEvent.click(screen.getByRole('button', { name: 'Usar como contexto' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ver todo el documento' }));
    expect(onUseAsContext).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('saves what the person writes, and cancelling writes nothing', async () => {
    const { onSave } = renderExplorer();
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Texto de la sección' }), ' Nunca.');
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onSave).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const field = screen.getByRole('textbox', { name: 'Texto de la sección' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Todos lo saben.');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onSave).toHaveBeenCalledWith('Todos lo saben.', 'Nadie se entera.');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps what was written and says why when it could not be saved', async () => {
    renderExplorer({ onSave: () => false });
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    await userEvent.type(screen.getByRole('textbox'), ' Mío.');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(screen.getByRole('alert').textContent).toContain('cambió');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Nadie se entera. Mío.');
  });

  it('offers no editing on a document that cannot be edited', () => {
    renderExplorer({ editable: false });
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
  });
});

describe('ChatComposer context chip', () => {
  it('shows what the next message refers to and lets the person remove it', async () => {
    const onRemove = vi.fn();
    render(<ChatComposer onSend={() => {}} placeholder="p" context={{ label: 'Sección: El problema', onRemove }} />);
    expect(screen.getByText('Sección: El problema')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
});

describe('SectionExplorer — focus and drafts', () => {
  it.each(['Guardar', 'Cancelar'])('keeps the focus in the section after %s', async (name) => {
    renderExplorer();
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    await userEvent.click(screen.getByRole('button', { name }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'El problema' }));
  });

  it('cannot be left by accident while writing', async () => {
    renderExplorer();
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    expect(screen.queryByRole('button', { name: 'Ver todo el documento' })).toBeNull();
  });
});

describe('ChatComposer — removing the context', () => {
  it('leaves the focus in the field', async () => {
    render(<ChatComposer onSend={() => {}} placeholder="p" context={{ label: 'Sección: A', onRemove: () => {} }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });
});
