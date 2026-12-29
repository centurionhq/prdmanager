/** WO-1092 (SDD-156, PRD-046 R16.3): media generation is offered nowhere, and each feature says why. */
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../src/api/media';
import { MediaDisabled } from '../../src/routes/construir/media/MediaDisabled';

vi.mock('../../src/api/media', () => ({ mediaCapabilities: vi.fn() }));
const off = (feature: 'image' | 'voice' | 'music' | 'video') => ({ feature, available: false as const, reason: 'x' });

beforeEach(() => vi.clearAllMocks());

describe('MediaDisabled', () => {
  it('names every disabled feature with its reason and offers no action', async () => {
    vi.mocked(api.mediaCapabilities).mockResolvedValue([off('image'), off('voice'), off('music'), off('video')]);
    render(<MediaDisabled orgSlug="o" projectSlug="p" />);

    expect(await screen.findByText('No hay proveedor de imágenes autorizado.')).toBeTruthy();
    expect(screen.getByText('No hay proveedor de voz autorizado.')).toBeTruthy();
    expect(screen.getByText('No hay proveedor de música autorizado.')).toBeTruthy();
    expect(screen.getByText('No hay proveedor autorizado. Exportar una animación a video sí está.')).toBeTruthy();
    expect(screen.getAllByText('Deshabilitada')).toHaveLength(4);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows nothing when the capabilities cannot be read', async () => {
    vi.mocked(api.mediaCapabilities).mockRejectedValue(new Error('no'));
    const view = render(<MediaDisabled orgSlug="o" projectSlug="p" />);
    await waitFor(() => expect(api.mediaCapabilities).toHaveBeenCalled());
    expect(view.container.textContent).toBe('');
  });
});
