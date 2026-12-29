/** The projection follows the revision the speaker is showing (WO-1042). */
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeckProjection } from '../../src/routes/construir/deck/DeckProjection';

const deck = (ids: string[]) => `<!doctype html><body>${ids.map((id) => `<section class="slide" id="${id}"></section>`).join('')}</body>`;
const getDesignFile = vi.fn();
vi.mock('../../src/api/design', () => ({
  getDesign: async () => ({ design: { revision: 1 } }),
  getDesignFile: (...args: unknown[]) => getDesignFile(...args),
  requestDesignPreview: async () => ({ url: 'https://preview.example.test/d/token/index.html' }),
}));
vi.mock('../../src/routes/ProjectShell', () => ({ useProjectShellContext: () => ({ orgSlug: 'o', projectSlug: 'p' }) }));
vi.mock('react-router', () => ({ useParams: () => ({ designId: 'd1' }) }));

let channel: { onmessage: ((event: { data: unknown }) => void) | null };
beforeEach(() => {
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      onmessage = null;
      constructor() {
        channel = this;
      }
      postMessage() {}
      close() {}
    },
  );
  getDesignFile.mockReset().mockResolvedValueOnce({ content: deck(['s1', 's2']) }).mockResolvedValue({ content: deck(['s1', 's2', 's2-copia']) });
});
afterEach(() => vi.unstubAllGlobals());

describe('the projection', () => {
  it('reads the deck again when the speaker is on a later revision, and shows the slide asked for', async () => {
    render(<DeckProjection />);
    await screen.findByTitle('Proyección: diapositiva 1 en un marco aislado');

    act(() => channel.onmessage!({ data: { type: 'show', slideId: 's2-copia', revision: 2 } }));

    await waitFor(() => expect(screen.getByTitle('Proyección: diapositiva 3 en un marco aislado')).toBeTruthy());
    expect(getDesignFile).toHaveBeenCalledTimes(2);
  });
});
