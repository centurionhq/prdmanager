/**
 * WO-941 (SDD-141, ADR-013 D2/D8): the design viewer. The frame is always isolated, only an address outside
 * the app's own origin is loaded, and what the design says back goes through a closed protocol.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesignPreview, type DesignPreviewProps } from '../../src/components/DesignPreview/DesignPreview';

const SRC = 'https://preview.example.test:8443/p/token/panel.html';

function setup(props: Partial<DesignPreviewProps> = {}) {
  const onScreen = vi.fn();
  const onSelectElement = vi.fn();
  const view = render(
    <DesignPreview
      title="Panel de atrasos"
      screens={['panel.html', 'aviso.html']}
      screen="panel.html"
      onScreen={onScreen}
      src={SRC}
      source="<main><h1>Órdenes</h1></main>"
      onSelectElement={onSelectElement}
      {...props}
    />,
  );
  return { ...view, onScreen, onSelectElement };
}

const frame = () => screen.getByTitle('Vista previa aislada de «Panel de atrasos»') as HTMLIFrameElement;
const button = (name: string) => screen.getByRole('button', { name });

/** Loads the frame and returns the port the design would hold. */
function loadFrame(): MessagePort {
  const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(frame());
  expect(post).toHaveBeenCalledOnce();
  const [message, origin, transfer] = post.mock.calls[0] as unknown as [string, string, MessagePort[]];
  expect([message, origin]).toEqual(['puente', '*']);
  return transfer[0]!;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

afterEach(() => vi.restoreAllMocks());

describe('DesignPreview — isolation', () => {
  it('loads the design in a frame that may run scripts but never shares an origin', () => {
    setup();
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame().getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame().getAttribute('src')).toBe(SRC);
    expect(frame().hasAttribute('srcdoc')).toBe(false);
  });

  it.each([
    ['the app’s own origin', `${window.location.origin}/p/token/panel.html`],
    ['a relative address', '/p/token/panel.html'],
    ['a data: address', 'data:text/html,<h1>x</h1>'],
    ['a javascript: address', 'javascript:alert(1)'],
  ])('refuses %s', (_case, src) => {
    setup({ src });
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('no está aislada');
  });

  it('shows the source as text, not as markup', async () => {
    setup({ source: '<img src=x onerror=alert(1)>' });
    await userEvent.click(button('Código'));
    expect(screen.getByRole('region', { name: 'Código de panel.html' }).textContent).toBe('<img src=x onerror=alert(1)>');
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('DesignPreview — the bridge', () => {
  it('passes on a selected element and a navigation to a screen of the design', async () => {
    const { onScreen, onSelectElement } = setup();
    const port = loadFrame();
    port.postMessage({ type: 'select', elementId: 'cn-12', label: 'botón «Avisar»' });
    port.postMessage({ type: 'navigate', path: 'aviso.html' });
    await waitFor(() => expect(onScreen).toHaveBeenCalledWith('aviso.html'));
    expect(onSelectElement).toHaveBeenCalledWith({ elementId: 'cn-12', label: 'botón «Avisar»' });
  });

  it('ignores anything outside the protocol', async () => {
    const { onScreen, onSelectElement } = setup();
    const port = loadFrame();
    for (const message of [
      'navigate',
      { type: 'navigate', path: 'otro.html' },
      { type: 'navigate', path: 'https://evil.example' },
      { type: 'select', elementId: 'cn 12', label: 'x' },
      { type: 'select', elementId: 'cn-12', label: 'x'.repeat(200) },
      { type: 'select', elementId: 'cn-12', label: 'x', run: 'publish' },
      { type: 'publish' },
    ]) {
      port.postMessage(message);
    }
    await settle();
    expect(onScreen).not.toHaveBeenCalled();
    expect(onSelectElement).not.toHaveBeenCalled();
  });

  it('does not hand a second channel to whatever the frame navigated to', () => {
    setup();
    loadFrame();
    const again = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {});
    again.mockClear();
    fireEvent.load(frame());
    expect(again).not.toHaveBeenCalled();
  });
});

describe('DesignPreview — controls', () => {
  it('renders the design at the real width of each device', async () => {
    setup();
    expect(button('Escritorio').getAttribute('aria-pressed')).toBe('true');
    expect(frame().style.width).toBe('1280px');
    await userEvent.click(button('Tablet'));
    expect(frame().style.width).toBe('768px');
    await userEvent.click(button('375 px'));
    expect(frame().style.width).toBe('375px');
    expect(button('375 px').getAttribute('aria-pressed')).toBe('true');
  });

  it('zooms between 50 and 150 %', async () => {
    setup();
    for (let i = 0; i < 3; i += 1) await userEvent.click(button('Alejar'));
    expect(screen.getByText('50 %')).toBeTruthy();
    expect((button('Alejar') as HTMLButtonElement).disabled).toBe(true);
    for (let i = 0; i < 5; i += 1) await userEvent.click(button('Acercar'));
    expect(screen.getByText('150 %')).toBeTruthy();
    expect((button('Acercar') as HTMLButtonElement).disabled).toBe(true);
  });

  it('changes screen, and offers no choice with a single one', async () => {
    const { onScreen, unmount } = setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Pantalla' }), 'aviso.html');
    expect(onScreen).toHaveBeenCalledWith('aviso.html');
    unmount();
    setup({ screens: ['panel.html'] });
    expect(screen.queryByRole('combobox', { name: 'Pantalla' })).toBeNull();
  });

  it('says why there is nothing to see', () => {
    setup({ src: null, error: 'No pudimos pedir la vista previa.' });
    expect(screen.getByRole('alert').textContent).toContain('No pudimos pedir la vista previa.');
    expect(document.querySelector('iframe')).toBeNull();
  });
});
