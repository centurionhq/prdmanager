/** WO-1096 (SDD-156): the bar of an animated screen, by pointer and keyboard, and what its frame is told. */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardFrame, type BoardFrameProps } from '../../src/components/DesignBoard/BoardFrame';
import { AnimationControls } from '../../src/components/DesignPreview/AnimationControls';

const STATE = { playing: true, time: 3.2, duration: 8, reduced: false };

describe('AnimationControls', () => {
  it('pauses, plays and starts over, and says where it is', async () => {
    const onAction = vi.fn();
    const { rerender } = render(<AnimationControls {...STATE} onAction={onAction} />);
    expect(screen.getByRole('group', { name: 'Animación' }).textContent).toContain('0:03 / 0:08');

    await userEvent.click(screen.getByRole('button', { name: 'Pausar' }));
    rerender(<AnimationControls {...STATE} playing={false} onAction={onAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reproducir' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reiniciar' }));

    expect(onAction.mock.calls.map(([action]) => action)).toEqual(['pause', 'play', 'restart']);
  });

  it('toggles with Space wherever the focus is on the bar', async () => {
    const onAction = vi.fn();
    render(<AnimationControls {...STATE} onAction={onAction} />);
    screen.getByRole('button', { name: 'Reiniciar' }).focus();

    await userEvent.keyboard(' ');

    expect(onAction.mock.calls).toEqual([['pause']]);
  });

  it('says why it starts paused with reduced motion', () => {
    render(<AnimationControls {...STATE} playing={false} reduced onAction={() => {}} />);
    expect(screen.getByText('Tu sistema pide menos movimiento: empieza en pausa.')).toBeTruthy();
  });
});

describe('what an animated screen says and is told', () => {
  const SRC = 'https://preview.example.test:8443/p/token/index.html';
  const BOX = { key: 'd1:index.html', designId: 'd1', path: 'index.html', x: 0, y: 160, width: 1280, height: 800 };
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  let port: MessagePort | undefined;
  afterEach(() => port?.close());

  it('passes on its state and hears only the closed set of actions', async () => {
    const post = vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get');
    const postMessage = vi.fn();
    post.mockReturnValue({ postMessage } as unknown as Window);
    const onMessage = vi.fn();
    const props: BoardFrameProps = { box: BOX, designTitle: 'Panel', state: { kind: 'live', src: SRC }, active: true, covered: false, highlight: null, onActivate: vi.fn(), onFocus: vi.fn(), onRetry: vi.fn(), onMessage };
    const view = render(<BoardFrame {...props} />);
    act(() => void document.querySelector('iframe')!.dispatchEvent(new Event('load')));
    const [init, , transfer] = postMessage.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
    port = transfer[0]!;
    const heard: unknown[] = [];
    port.onmessage = (event) => heard.push(event.data);
    port.postMessage({ type: 'ready', session: init.session });
    port.postMessage({ type: 'animation', session: init.session, ...STATE });
    port.postMessage({ type: 'animation', session: init.session, ...STATE, playing: 'si' });
    await settle();

    view.rerender(<BoardFrame {...props} animate={{ action: 'pause', at: 1 }} />);
    await settle();

    expect(onMessage.mock.calls.map(([message]) => message.type)).toEqual(['ready', 'animation']);
    expect(heard).toContainEqual({ type: 'animation', action: 'pause' });
    post.mockRestore();
  });
});
