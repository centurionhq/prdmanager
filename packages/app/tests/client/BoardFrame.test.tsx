/** WO-1132 (SDD-160, ADR-016 D2/D4): one screen of the board -- its states, its cover and its isolation. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BoardFrame, type BoardFrameProps } from '../../src/components/DesignBoard/BoardFrame';

const BOX = { key: 'd1:index.html', designId: 'd1', path: 'index.html', x: 0, y: 160, width: 1280, height: 800 };
const SRC = 'https://preview.example.test:8443/p/token/index.html';

function setup(props: Partial<BoardFrameProps> = {}) {
  const handlers = { onActivate: vi.fn(), onFocus: vi.fn(), onRetry: vi.fn(), onMessage: vi.fn() };
  render(<BoardFrame box={BOX} designTitle="Panel" state={{ kind: 'live', src: SRC }} active={false} covered highlight={null} {...handlers} {...props} />);
  return handlers;
}

const iframe = () => document.querySelector('iframe');
const cover = () => screen.queryByRole('button', { name: 'Elegir la pantalla index.html de «Panel»' });

describe('BoardFrame', () => {
  it('frames the screen so that it may run scripts but never shares an origin', () => {
    setup();
    expect(iframe()!.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe()!.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe()!.getAttribute('src')).toBe(SRC);
    expect(iframe()!.hasAttribute('srcdoc')).toBe(false);
  });

  it.each([
    ['the app’s own origin', `${window.location.origin}/p/token/index.html`],
    ['a relative address', '/p/token/index.html'],
    ['a data: address', 'data:text/html,<h1>x</h1>'],
    ['a javascript: address', 'javascript:alert(1)'],
  ])('refuses %s', (_case, src) => {
    setup({ state: { kind: 'live', src } });
    expect(iframe()).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('no está aislada');
  });

  it('is chosen with the keyboard through its cover, which goes away once active', async () => {
    const { onActivate, onFocus } = setup();
    await userEvent.tab();
    expect(document.activeElement).toBe(cover());
    expect(onFocus).toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(onActivate).toHaveBeenCalledOnce();
  });

  it('says it is active and lets the screen take the input', () => {
    setup({ active: true, covered: false });
    expect(screen.getByText('index.html · activa (Esc)')).toBeTruthy();
    expect(cover()).toBeNull();
    expect(iframe()!.getAttribute('tabindex')).toBe('0');
  });

  it('shows a marker with its name out of view, and can still be chosen', () => {
    setup({ state: { kind: 'placeholder' } });
    expect(iframe()).toBeNull();
    expect(screen.getAllByText('index.html')).toHaveLength(2);
    expect(cover()).toBeTruthy();
  });

  it('shows that it is loading or being generated', () => {
    setup({ state: { kind: 'loading' } });
    expect(screen.getByText('Cargando…')).toBeTruthy();
    setup({ state: { kind: 'generating' } });
    expect(screen.getByText('Generando…')).toBeTruthy();
  });

  it('says why it failed and offers to try again, with nothing over the button', async () => {
    const { onRetry } = setup({ state: { kind: 'error', message: 'Sin red.' } });
    expect(screen.getByRole('alert').textContent).toContain('Sin red.');
    expect(cover()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
