/** WO-1084/1087 (canvas `Construir-Importar*.dc.html`): nothing is read or created until the person's click. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ExchangeCardData } from '../../src/routes/construir/import/ExchangeCard.js';
import { ExchangeCard } from '../../src/routes/construir/import/ExchangeCard.js';

const show = (card: ExchangeCardData) => {
  const onAnswer = vi.fn();
  render(<ExchangeCard card={card} onAnswer={onAnswer} />);
  return onAnswer;
};
const base = { id: 'c1', kind: 'confirm' } as const;

describe('ExchangeCard', () => {
  it('an address: what is copied, and a preview before anything', async () => {
    const onAnswer = show({ ...base, action: 'import_design', title: 'https://a.test/p', request: { source: 'url', url: 'https://a.test/p' } });
    expect(screen.getByText('Copio HTML y estilos, sin scripts ni recursos externos.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Traer vista previa' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: true });
  });

  it('a repository: the person unticks files and only the rest are read', async () => {
    const onAnswer = show({ ...base, action: 'import_design', title: 'a/b', request: { source: 'repository', repository: 'a/b', paths: ['x.css', 'y.html'] } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'y.html' }));
    await userEvent.click(screen.getByRole('button', { name: 'Traer vista previa' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: true, paths: ['x.css'] });
  });

  it('a capture says the model does not see it', () => {
    show({ ...base, action: 'import_design', title: 'pantalla.png', request: { source: 'capture', attachmentId: 'a1' } });
    expect(screen.getByText(/No veo la imagen/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Poner de referencia' })).toBeTruthy();
  });

  it('a failed try says why and offers to try again', () => {
    show({ ...base, action: 'import_design', title: 'https://a.test/p', request: { source: 'url', url: 'https://a.test/p' }, failure: 'Ese destino no está permitido en este servidor.' });
    expect(screen.getByText('No se importó nada')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('an export asks before queueing', async () => {
    const onAnswer = show({ ...base, action: 'export_design', title: 'Panel', designId: '00000000-0000-0000-0000-000000000000', format: 'png', viewport: 'mobile' });
    expect(screen.getByText(/Imagen PNG/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: false });
  });
});
