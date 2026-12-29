/** WO-1107 (SDD-156): the sketch travels as an attached SVG and only a written description tells what it is. */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ChatComposer } from '../../src/components/ChatComposer/ChatComposer';
import { SKETCH_FILE_NAME } from '../../src/components/SketchPad/SketchPad';
import { SketchAttachment } from '../../src/routes/construir/SketchAttachment';

function Screen({ onSend }: { onSend: (text: string, files: readonly File[]) => void }) {
  const [files, setFiles] = useState<readonly File[]>([]);
  return (
    <>
      <SketchAttachment onAttach={(file) => setFiles([file])} />
      <ChatComposer placeholder="Escribí" onSend={(text) => onSend(text, files)} attachments={{ files, onAdd: () => {}, onRemove: () => setFiles([]) }} />
    </>
  );
}

const draw = () => {
  const surface = screen.getByRole('img', { name: 'Boceto' });
  for (const type of ['pointerdown', 'pointerup']) fireEvent(surface, new MouseEvent(type, { bubbles: true, clientX: 9, clientY: 9, button: 0 }));
};

describe('SketchAttachment', () => {
  it('attaches the drawing, warns that the model cannot see it, and asks for the description', async () => {
    const onSend = vi.fn();
    render(<Screen onSend={onSend} />);
    await userEvent.click(screen.getByRole('button', { name: 'Boceto' }));
    draw();
    await userEvent.click(screen.getByRole('button', { name: 'Adjuntar al mensaje' }));

    expect(screen.queryByRole('img', { name: 'Boceto' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Quitar boceto' })).toBeTruthy();
    expect(screen.getByText('El modelo no ve el dibujo: describilo en el mensaje. El boceto queda adjunto.')).toBeTruthy();
    expect(screen.getByText('Falta la descripción: sin ella no sé qué hay en el boceto.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByPlaceholderText('Describí el boceto'), 'Un tablero con tres columnas');
    expect(screen.queryByText(/Falta la descripción/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    const [text, files] = onSend.mock.calls[0]!;
    expect(text).toBe('Un tablero con tres columnas');
    expect(files.map((file: File) => [file.name, file.type])).toEqual([[SKETCH_FILE_NAME, 'image/svg+xml']]);
  });

  it('is closed without attaching with the same button or Escape', async () => {
    render(<Screen onSend={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Boceto' }));
    await userEvent.click(screen.getByRole('button', { name: 'Boceto' }));
    expect(screen.queryByRole('img', { name: 'Boceto' })).toBeNull();
  });
});
