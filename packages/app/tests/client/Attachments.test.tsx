/** WO-1079 (canvas `Construir-Importar-Adjuntos.dc.html`): upload, what was refused and what the model sees. */
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import * as api from '../../src/api/attachments.js';
import { ChatComposer } from '../../src/components/ChatComposer/ChatComposer.js';
import { AttachmentNotice } from '../../src/routes/construir/Attachments.js';
import { useAttachments } from '../../src/routes/construir/use-attachments.js';

afterEach(() => vi.restoreAllMocks());

const file = (name: string, type: string) => new File(['x'], name, { type });
const view = (name: string, over: Partial<api.AttachmentView> = {}): api.AttachmentView => ({
  id: name, name, type: 'text/plain', bytes: 1, width: null, height: null, createdAt: '2026-12-29T00:00:00Z', path: null, readable: true, ...over,
});

describe('useAttachments', () => {
  it('uploads each file once, keeps the refused ones with their reason and reports an unreadable PDF', async () => {
    const upload = vi.spyOn(api, 'uploadAttachment').mockImplementation(async (_o, _p, _c, sent) => {
      if (sent.name === 'video.mp4') throw new ApiClientError(400, 'validation_error', 'this kind of file cannot be attached');
      if (sent.name === 'big.csv') throw new ApiClientError(413, 'payload_too_large', 'too large');
      return view(sent.name, sent.name === 'brief.pdf' ? { type: 'application/pdf', readable: false } : {});
    });
    vi.spyOn(api, 'listAttachments').mockResolvedValue([]);
    const { result } = renderHook(() => useAttachments('o', 'p'));
    act(() => result.current.field.onAdd([file('video.mp4', 'video/mp4'), file('big.csv', 'text/csv'), file('brief.pdf', 'application/pdf'), file('tokens.css', 'text/css')]));
    await act(() => result.current.upload('c1'));
    expect(result.current.refused).toEqual([
      { name: 'video.mp4', reason: 'tipo no admitido' },
      { name: 'big.csv', reason: 'supera el tamaño admitido' },
    ]);
    expect(result.current.unreadable).toEqual(['brief.pdf']);
    // Only what a design system card reads stays on the field, and it is not uploaded again.
    expect(result.current.field.files.map((left) => left.name)).toEqual(['tokens.css']);
    await act(() => result.current.upload('c1'));
    expect(upload).toHaveBeenCalledTimes(4);
  });

  it('says what was not attached', () => {
    render(<AttachmentNotice refused={[{ name: 'informe.docx', reason: 'Word no se admite' }]} unreadable={['brief.pdf']} />);
    expect(screen.getByText('1 archivo no se adjuntó')).toBeTruthy();
    expect(screen.getByText(/Word no se admite/)).toBeTruthy();
    expect(screen.getByText(/No se pudo leer «brief.pdf»/)).toBeTruthy();
  });
});

describe('ChatComposer with an image attached', () => {
  it('says the model does not see images', () => {
    render(<ChatComposer onSend={() => {}} placeholder="p" attachments={{ files: [file('logo.png', 'image/png')], onAdd: () => {}, onRemove: () => {} }} />);
    expect(screen.getByText(/El modelo no ve imágenes. «logo.png»/)).toBeTruthy();
  });
});
