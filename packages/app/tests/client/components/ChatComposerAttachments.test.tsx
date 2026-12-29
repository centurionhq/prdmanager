// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatComposer } from '../../../src/components/ChatComposer/ChatComposer.js';

afterEach(cleanup);

describe('ChatComposer attachments (WO-1014)', () => {
  it('offers to attach, names each file and lets it be taken off', () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    const css = new File(['a'], 'variables.css');
    render(<ChatComposer onSend={() => {}} placeholder="Escribí" attachments={{ files: [css], onAdd, onRemove }} />);
    expect(screen.getByRole('button', { name: 'Adjuntar' })).toBeDefined();
    expect(screen.getByPlaceholderText('Contá qué hacer con estos archivos')).toBeDefined();
    const added = new File(['b'], 'DESIGN.md');
    fireEvent.change(screen.getByTestId('composer-files'), { target: { files: [added] } });
    expect(onAdd).toHaveBeenCalledWith([added]);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar variables.css' }));
    expect(onRemove).toHaveBeenCalledWith(css);
  });

  it('has no attach button where nothing takes files', () => {
    render(<ChatComposer onSend={() => {}} placeholder="Escribí" />);
    expect(screen.queryByRole('button', { name: 'Adjuntar' })).toBeNull();
  });
});
