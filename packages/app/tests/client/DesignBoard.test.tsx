/**
 * WO-1131 and WO-1132 (SDD-160, ADR-016): the board of screens -- moving and zooming by button, key and wheel,
 * one active screen at a time over isolated frames, and the states a frame can be in.
 */
import { LIVE_FRAMES_MAX } from '../../src/components/DesignBoard/frame-policy';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWAP_TIMEOUT_MS } from '../../src/components/DesignBoard/BoardFrame';
import { DesignBoard, type BoardDesign, type DesignBoardProps } from '../../src/components/DesignBoard/DesignBoard';

const url = (path: string) => `https://preview.example.test/p/token/${path}`;
const ready = (path: string) => ({ path, src: url(path), error: null });
const DESIGNS: BoardDesign[] = [
  { id: 'd1', title: 'Panel', screens: [ready('index.html'), ready('detalle.html')], generating: false },
  { id: 'd2', title: 'Aviso', screens: [ready('index.html')], generating: false },
];

function Board(props: Partial<DesignBoardProps>) {
  const [active, setActive] = useState<string | null>(null);
  return (
    <DesignBoard designs={DESIGNS} active={active} onActive={setActive} highlight={null} goTo={null} onLive={() => {}} onRetry={() => {}} onSelectElement={() => {}} onNavigate={() => {}} {...props} />
  );
}

const setup = (props: Partial<DesignBoardProps> = {}) => render(<Board {...props} />);
const pick = (path: string, design: string) => screen.queryByRole('button', { name: `Elegir la pantalla ${path} de «${design}»` });
const frame = (path: string, design: string) => screen.getByTitle(`Vista previa aislada de «${design}» · ${path}`) as HTMLIFrameElement;
const loading = (path: string, design: string) => screen.queryByTitle(`Cargando la versión nueva de «${design}» (${path})`) as HTMLIFrameElement | null;
const board = () => screen.getByRole('application');
const button = (name: string) => screen.getByRole('button', { name });
const percent = () => screen.getByRole('status', { name: 'Zoom' }).textContent;
const transform = () => (document.querySelector('[data-board-world]')!.parentElement as HTMLElement).style.transform;
const offset = () => /translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(transform())!.slice(1).map(Number);

/** The frame's load hands the bridge a port; this is the design's end of it. */
function bridge(iframe: HTMLIFrameElement) {
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(iframe);
  const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
  const received: unknown[] = [];
  transfer[0]!.onmessage = (event) => received.push(event.data);
  return { received, say: (message: object) => act(async () => (transfer[0]!.postMessage({ ...message, session: init.session }), await new Promise((done) => setTimeout(done, 20)))) };
}

beforeEach(() => {
  // Without motion every change of view is immediate.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DesignBoard — what is on it', () => {
  it('says there are no screens yet', () => {
    setup({ designs: [] });
    expect(screen.getByText('Todavía no hay pantallas')).toBeTruthy();
    expect(screen.queryByRole('application')).toBeNull();
  });

  it('shows every screen of every design at once, each in a frame that never shares an origin', () => {
    setup();
    expect(screen.getByText('Panel')).toBeTruthy();
    expect(screen.getByText('Aviso')).toBeTruthy();
    const frames = document.querySelectorAll('iframe');
    expect(frames).toHaveLength(3);
    for (const iframe of frames) {
      expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
      expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
      // Inactive screens are out of the tab order and take no input of their own.
      expect(iframe.getAttribute('tabindex')).toBe('-1');
    }
  });

  it('says of each screen whether it is loading, failed or being generated', async () => {
    const onRetry = vi.fn();
    setup({
      onRetry,
      designs: [{ id: 'd1', title: 'Panel', generating: true, screens: [{ path: 'index.html', src: null, error: null }, { path: 'otra.html', src: null, error: 'No se pudo cargar.' }] }],
    });
    expect(screen.getByText('Cargando…')).toBeTruthy();
    expect(screen.getByText('Generando…')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('No se pudo cargar.');
    await userEvent.click(button('Reintentar'));
    expect(onRetry).toHaveBeenCalledWith('d1:otra.html');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('refuses an address that is not isolated from the app', () => {
    setup({ designs: [{ id: 'd1', title: 'Panel', generating: false, screens: [{ path: 'index.html', src: `${window.location.origin}/p/x`, error: null }] }] });
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('no está aislada');
  });
});

describe('DesignBoard — the active screen', () => {
  it('is one at a time: a click takes the cover off it and Escape puts it back', async () => {
    const onActive = vi.fn();
    setup();
    await userEvent.click(pick('index.html', 'Panel')!);
    expect(screen.getByText('index.html · activa (Esc)')).toBeTruthy();
    expect(pick('index.html', 'Panel')).toBeNull();
    expect(frame('index.html', 'Panel').getAttribute('tabindex')).toBe('0');

    await userEvent.click(pick('detalle.html', 'Panel')!);
    expect(pick('index.html', 'Panel')).toBeTruthy();
    expect(screen.getAllByText(/activa \(Esc\)/)).toHaveLength(1);

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText(/activa \(Esc\)/)).toBeNull();
    expect(document.activeElement).toBe(pick('detalle.html', 'Panel'));
    expect(onActive).not.toHaveBeenCalled();
  });

  it('can be chosen with the keyboard', async () => {
    setup();
    pick('index.html', 'Aviso')!.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByText('index.html · activa (Esc)')).toBeTruthy();
  });

  it('tells what was picked and follows links to screens of its design only', async () => {
    const onSelectElement = vi.fn();
    const onNavigate = vi.fn();
    setup({ onSelectElement, onNavigate });
    const { say } = bridge(frame('index.html', 'Panel'));
    await say({ type: 'select', elementId: 'cn-7', tag: 'button', text: 'Avisar' });
    expect(onSelectElement).toHaveBeenCalledWith('d1', 'index.html', { elementId: 'cn-7', label: 'botón «Avisar»' });
    await say({ type: 'navigate', path: 'no-existe.html' });
    expect(onNavigate).not.toHaveBeenCalled();
    await say({ type: 'navigate', path: 'detalle.html' });
    expect(onNavigate).toHaveBeenCalledWith('d1', 'detalle.html');
  });

  it('asks the bridge to outline the chosen element, and no other screen', async () => {
    const view = setup({ active: 'd1:index.html', highlight: 'cn-7' });
    const panel = bridge(frame('index.html', 'Panel'));
    await panel.say({ type: 'ready' });
    await waitFor(() => expect(panel.received).toContainEqual({ type: 'highlight', elementId: 'cn-7' }));
    view.rerender(<Board active="d1:detalle.html" highlight={null} />);
    await waitFor(() => expect(panel.received).toContainEqual({ type: 'highlight', elementId: null }));
  });

  it('starts a changed screen at the device height again, so that it can shrink', async () => {
    const at = (stamp: string): BoardDesign[] => [{ id: 'd1', title: 'Panel', generating: false, screens: [{ ...ready('index.html'), stamp }] }];
    const view = setup({ designs: at('1') });
    await bridge(frame('index.html', 'Panel')).say({ type: 'height', height: 3000 });
    expect(frame('index.html', 'Panel').style.height).toBe('3000px');
    const next: BoardDesign[] = [{ ...at('2')[0]!, screens: [{ ...at('2')[0]!.screens[0]!, src: url('index.html?v=2') }] }];
    view.rerender(<Board designs={next} />);
    await bridge(loading('index.html', 'Panel')!).say({ type: 'ready' });
    expect(frame('index.html', 'Panel').style.height).toBe('800px');
  });

  it('stops following a screen whose height keeps changing', async () => {
    setup();
    const { say } = bridge(frame('index.html', 'Panel'));
    for (let height = 900; height < 900 + 40; height += 1) await say({ type: 'height', height });
    expect(frame('index.html', 'Panel').style.height).toBe('919px');
  });

  it('grows a frame to the height of its content, within bounds', async () => {
    setup();
    const { say } = bridge(frame('index.html', 'Panel'));
    await say({ type: 'height', height: 2400 });
    expect(frame('index.html', 'Panel').style.height).toBe('2400px');
    await say({ type: 'height', height: 20_000 });
    expect(frame('index.html', 'Panel').style.height).toBe('8000px');
  });
});

describe('DesignBoard — moving and zooming', () => {
  it('zooms with its buttons and goes back to 100 %', async () => {
    setup();
    expect(percent()).toBe('100 %');
    await userEvent.click(button('Alejar'));
    expect(percent()).toBe('80 %');
    await userEvent.click(button('Acercar'));
    await userEvent.click(button('Acercar'));
    expect(percent()).toBe('125 %');
    await userEvent.click(button('Ver al 100 % (tecla 1)'));
    expect(percent()).toBe('100 %');
  });

  it('moves and zooms with the keyboard', async () => {
    setup();
    board().focus();
    const [x, y] = offset();
    await userEvent.keyboard('{ArrowRight}{ArrowDown}');
    expect(offset()).toEqual([x! - 80, y! - 80]);
    await userEvent.keyboard('-');
    expect(percent()).toBe('80 %');
    await userEvent.keyboard('+');
    expect(percent()).toBe('100 %');
    await userEvent.keyboard('-1');
    expect(percent()).toBe('100 %');
  });

  it('pans with the wheel and zooms with Ctrl or Cmd held, keeping the browser from doing it', () => {
    setup();
    const [x, y] = offset();
    expect(fireEvent.wheel(board(), { deltaX: 30, deltaY: 50 })).toBe(false);
    expect(offset()).toEqual([x! - 30, y! - 50]);
    for (const key of ['ctrlKey', 'metaKey']) {
      fireEvent.wheel(board(), { deltaY: -100, [key]: true });
    }
    expect(Number.parseInt(percent()!, 10)).toBeGreaterThan(150);
  });

  it('moves the view with the gestures the active screen forwards', async () => {
    setup();
    await userEvent.click(pick('index.html', 'Panel')!);
    const { say } = bridge(frame('index.html', 'Panel'));
    const [x, y] = offset();
    await say({ type: 'wheel', dx: 0, dy: 40, x: 1, y: 1, ctrl: false, meta: false, shift: false });
    expect(offset()).toEqual([x, y! - 40]);
    await say({ type: 'space', down: true });
    expect(document.querySelectorAll('[data-cover]')).toHaveLength(3);
    await say({ type: 'space', down: false });
    expect(document.querySelectorAll('[data-cover]')).toHaveLength(2);
    await say({ type: 'escape' });
    expect(screen.queryByText(/activa \(Esc\)/)).toBeNull();
  });

  it('takes the wheel with Shift forwarded by the active screen as sideways', async () => {
    setup();
    await userEvent.click(pick('index.html', 'Panel')!);
    const { say } = bridge(frame('index.html', 'Panel'));
    const before = offset();
    await say({ type: 'wheel', dx: 0, dy: 40, x: 1, y: 1, ctrl: false, meta: false, shift: true });
    expect(offset()).toEqual([before[0]! - 40, before[1]]);
  });

  it('covers every screen while the space bar is held', () => {
    setup({ active: 'd1:index.html' });
    board().focus();
    fireEvent.keyDown(board(), { key: ' ' });
    expect(document.querySelectorAll('[data-cover]')).toHaveLength(3);
    fireEvent.keyUp(board(), { key: ' ' });
    expect(document.querySelectorAll('[data-cover]')).toHaveLength(2);
  });

  it('changes the device of every screen', async () => {
    setup();
    await userEvent.click(within(screen.getByRole('group', { name: 'Dispositivo' })).getByRole('button', { name: '375' }));
    for (const iframe of document.querySelectorAll('iframe')) expect(iframe.style.width).toBe('375px');
  });

  it('keeps the screen it went to in view when the pane changes size under it (WO-1139)', async () => {
    let resize: (width: number, height: number) => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly report: ResizeObserverCallback) {}
        observe(element: Element) {
          resize = (width, height) => this.report([{ target: element, contentRect: { width, height } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
          resize(848, 500);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Ir a pantalla' }), 'd1:detalle.html');
    const went = percent();
    act(() => resize(848, 250));
    await waitFor(() => expect(percent()).not.toBe(went));

    // Once the person has moved the view, a new size leaves it where they put it.
    await userEvent.click(button('Acercar'));
    const moved = transform();
    act(() => resize(848, 500));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(transform()).toBe(moved);
  });

  it('shows everything on demand, and goes to a screen from the list', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly report: ResizeObserverCallback) {}
        observe(element: Element) {
          this.report([{ target: element, contentRect: { width: 848, height: 500 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    setup();
    // It opens showing everything.
    await waitFor(() => expect(Number.parseInt(percent()!, 10)).toBeLessThan(50));
    const fitted = percent();
    await userEvent.click(button('Ver al 100 % (tecla 1)'));
    await userEvent.click(button('Ajustar todo (tecla 0)'));
    expect(percent()).toBe(fitted);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Ir a pantalla' }), 'd2:index.html');
    expect(screen.getByText('index.html · activa (Esc)')).toBeTruthy();
    expect(percent()).not.toBe(fitted);
  });

  it('keeps every place in the DOM and mounts only what the policy says', async () => {
    const onLive = vi.fn();
    const many: BoardDesign[] = [{ id: 'd1', title: 'Muchas', generating: false, screens: Array.from({ length: LIVE_FRAMES_MAX + 10 }, (_, i) => ready(`p${i}.html`)) }];
    setup({ designs: many, onLive });
    expect(document.querySelectorAll('[data-board-frame]')).toHaveLength(LIVE_FRAMES_MAX + 10);
    expect(document.querySelectorAll('iframe')).toHaveLength(LIVE_FRAMES_MAX);
    expect(onLive.mock.lastCall![0]).toHaveLength(LIVE_FRAMES_MAX);
    // A screen chosen from outside the cap comes alive, and the DOM keeps its order.
    const order = [...document.querySelectorAll('[data-board-frame]')].map((node) => node.getAttribute('data-board-frame'));
    await userEvent.click(pick('p59.html', 'Muchas')!);
    expect(frame('p59.html', 'Muchas')).toBeTruthy();
    expect([...document.querySelectorAll('[data-board-frame]')].map((node) => node.getAttribute('data-board-frame'))).toEqual(order);
  });
});

describe('DesignBoard — a screen that changed is updated in place (WO-1153)', () => {
  const panel = (version: number): BoardDesign[] => [
    { id: 'd1', title: 'Panel', generating: false, screens: [{ path: 'index.html', src: url(`index.html?v=${version}`), error: null, stamp: `${version}` }, { ...ready('detalle.html'), stamp: '1' }] },
  ];

  it('loads the new version out of sight and swaps it in when it is ready, keeping outline, height and the other frames', async () => {
    const view = setup({ designs: panel(1), active: 'd1:index.html', highlight: 'cn-7' });
    const before = frame('index.html', 'Panel');
    const other = frame('detalle.html', 'Panel');
    await bridge(before).say({ type: 'height', height: 2000 });
    view.rerender(<Board designs={panel(2)} active="d1:index.html" highlight="cn-7" />);

    // The one on screen stays until the new one is ready: no blank in between.
    expect(frame('index.html', 'Panel')).toBe(before);
    expect(before.style.height).toBe('2000px');
    const next = loading('index.html', 'Panel')!;
    expect(next.getAttribute('src')).toBe(url('index.html?v=2'));
    expect(next.style.visibility).toBe('hidden');
    expect(next.style.height).toBe('800px');
    expect(next.getAttribute('sandbox')).toBe('allow-scripts');
    expect(next.getAttribute('tabindex')).toBe('-1');

    const fresh = bridge(next);
    await fresh.say({ type: 'ready' });
    await fresh.say({ type: 'height', height: 900 });
    expect(before.isConnected).toBe(false);
    expect(frame('index.html', 'Panel')).toBe(next);
    expect(next.style.visibility).toBe('');
    expect(next.style.height).toBe('900px');
    await waitFor(() => expect(fresh.received).toContainEqual({ type: 'highlight', elementId: 'cn-7' }));
    expect(frame('detalle.html', 'Panel')).toBe(other);
    expect(loading('detalle.html', 'Panel')).toBeNull();
  });

  it('swaps anyway when the new version never says it is ready', () => {
    vi.useFakeTimers();
    try {
      const view = setup({ designs: panel(1) });
      view.rerender(<Board designs={panel(2)} />);
      expect(loading('index.html', 'Panel')).toBeTruthy();
      act(() => void vi.advanceTimersByTime(SWAP_TIMEOUT_MS));
      expect(loading('index.html', 'Panel')).toBeNull();
      expect(frame('index.html', 'Panel').getAttribute('src')).toBe(url('index.html?v=2'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a new address that is not isolated from the app, without framing it', () => {
    const view = setup({ designs: panel(1) });
    const bad: BoardDesign[] = [{ id: 'd1', title: 'Panel', generating: false, screens: [{ path: 'index.html', src: `${window.location.origin}/p/x`, error: null }] }];
    view.rerender(<Board designs={bad} />);
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('no está aislada');
  });
});
