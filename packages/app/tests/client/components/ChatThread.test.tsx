import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CONSTRUIR_TOOL_NAMES } from '@prdm/contracts';
import { ChatComposer } from '../../../src/components/ChatComposer/ChatComposer.js';
import { ChatThread, type ChatThreadProps } from '../../../src/components/ChatThread/ChatThread.js';
import { TaskPlan } from '../../../src/components/TaskPlan/TaskPlan.js';

const PROPS: ChatThreadProps = { items: [], busy: false, elapsedMs: 0, reasoningChars: 0, finishReason: null, error: null };

describe('ChatThread (WO-910)', () => {
  it('is a polite live log with each message and who wrote it', () => {
    render(<ChatThread {...PROPS} items={[{ kind: 'user', id: '1', text: 'Se atrasan las órdenes' }, { kind: 'agent', id: '2', text: 'Es un caso de negocio' }]} />);
    const log = screen.getByRole('log', { name: 'Conversación' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(log.textContent).toContain('Se atrasan las órdenes');
    expect(log.textContent).toContain('AgenteEs un caso de negocio');
    expect(log.textContent).toContain('Vos: ');
  });

  it('says what each tool did in plain words, and why one failed', () => {
    render(
      <ChatThread
        {...PROPS}
        items={[
          { kind: 'activity', id: 'a', toolName: 'edit_draft', status: 'done' },
          { kind: 'activity', id: 'b', toolName: 'edit_draft', status: 'failed', errorCode: 'text_not_found' },
          { kind: 'activity', id: 'c', toolName: 'mystery', status: 'skipped' },
        ]}
      />,
    );
    expect(screen.getByText('Editó el documento')).toBeTruthy();
    expect(screen.getByText('No se pudo: editar el documento')).toBeTruthy();
    expect(screen.getByText('text_not_found')).toBeTruthy();
    expect(screen.getByText('Usó una herramienta (no se ejecutó)')).toBeTruthy();
  });

  it('says in words that a call was badly formed, never as a code', () => {
    render(<ChatThread {...PROPS} items={[{ kind: 'activity', id: 'a', toolName: 'ask_user', status: 'failed', errorCode: 'invalid_arguments' }]} />);
    const log = screen.getByRole('log');
    expect(log.textContent).toContain('No se pudo: preguntar');
    expect(log.textContent).toContain('El agente armó mal el pedido');
    expect(log.textContent).not.toContain('invalid_arguments');
  });

  it('shows what is happening and for how long while the turn runs', () => {
    const { rerender } = render(<ChatThread {...PROPS} busy />);
    expect(screen.getByRole('status').textContent).toContain('Esperando al modelo');
    rerender(<ChatThread {...PROPS} busy reasoningChars={10} elapsedMs={23000} />);
    expect(screen.getByRole('status').textContent).toBe('Pensando23 s');
    rerender(<ChatThread {...PROPS} busy items={[{ kind: 'activity', id: 'a', toolName: 'edit_draft', status: 'running' }]} />);
    expect(screen.getByRole('status').textContent).toContain('Editando el documento');
  });

  it.each([
    ['token_budget_exceeded', 'El agente se quedó sin presupuesto en este turno', 'Seguir'],
    ['max_iterations', 'El agente llegó al límite de pasos de este turno', 'Seguir'],
    ['truncated', 'La respuesta quedó cortada', 'Seguir'],
    ['aborted', 'Lo detuviste', 'Seguir desde acá'],
    ['error', 'El turno se interrumpió', 'Reintentar'],
  ] as const)('explains a turn that ended with %s and offers to go on', async (finishReason, title, action) => {
    const onContinue = vi.fn();
    render(<ChatThread {...PROPS} finishReason={finishReason} onContinue={onContinue} />);
    expect(screen.getByRole('alert').textContent).toContain(title);
    await userEvent.click(screen.getByRole('button', { name: action }));
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it('says nothing about a normal ending', () => {
    render(<ChatThread {...PROPS} finishReason="stop" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells a spent daily quota apart from a burst of messages', () => {
    const { rerender } = render(<ChatThread {...PROPS} error={{ code: 'rate_limited', message: 'this organization has used its daily token budget' }} />);
    expect(screen.getByRole('alert').textContent).toContain('Se agotó el cupo de chat de hoy');
    rerender(<ChatThread {...PROPS} error={{ code: 'rate_limited', message: 'too many requests' }} />);
    expect(screen.getByRole('alert').textContent).toContain('Esperá un momento');
  });

  it('shows any other failure with its message', () => {
    render(<ChatThread {...PROPS} error={{ code: 'llm_error', message: 'the agent failed unexpectedly' }} finishReason="error" />);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('the agent failed unexpectedly');
  });
});

describe('TaskPlan (WO-910)', () => {
  const tasks = [
    { id: '1', title: 'Escribir el problema', status: 'done' as const },
    { id: '2', title: 'Escribir qué cambia', status: 'in_progress' as const },
    { id: '3', title: 'Proponer una métrica', status: 'pending' as const },
  ];

  it('writes every status, not only its color, and the current step', () => {
    render(<TaskPlan plan={{ tasks }} stopped={false} />);
    expect(screen.getByText('Paso 2 de 3')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Escribir el problemahecho', 'Escribir qué cambiaen curso', 'Proponer una métricapendiente']);
  });

  it('says when it was stopped and when it finished', () => {
    const { rerender } = render(<TaskPlan plan={{ tasks }} stopped />);
    expect(screen.getByText('Detenido')).toBeTruthy();
    expect(screen.getByText('detenido')).toBeTruthy();
    rerender(<TaskPlan plan={{ tasks: tasks.map((task) => ({ ...task, status: 'done' as const })) }} stopped={false} />);
    expect(screen.getByText('Terminado')).toBeTruthy();
  });

  it('draws nothing for an empty plan', () => {
    const { container } = render(<TaskPlan plan={{ tasks: [] }} stopped={false} />);
    expect(container.textContent).toBe('');
  });
});

describe('ChatComposer (WO-910)', () => {
  it('sends with Enter or the button, keeps Shift+Enter as a new line and ignores blanks', async () => {
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} placeholder="Contá algo" />);
    const field = screen.getByRole('textbox', { name: 'Mensaje' });
    await userEvent.type(field, '   {Enter}');
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.type(field, 'uno{Shift>}{Enter}{/Shift}dos{Enter}');
    expect(onSend).toHaveBeenCalledWith('uno\ndos');
    expect((field as HTMLTextAreaElement).value).toBe('');
    await userEvent.type(field, 'tres');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(onSend).toHaveBeenLastCalledWith('tres');
  });

  it('replaces Enviar with Detener while the turn runs', async () => {
    const onStop = vi.fn();
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} onStop={onStop} busy placeholder="Contá algo" />);
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
    await userEvent.type(screen.getByRole('textbox'), 'hola{Enter}');
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Detener' }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('can be disabled with the reason as its placeholder', () => {
    render(<ChatComposer onSend={vi.fn()} disabled placeholder="Sin cupo hasta mañana" />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ChatComposer — stopping (WO-910)', () => {
  // A browser applies a click's default action to the button as it is by then: reused, "Detener" would submit.
  it('does not turn the Detener button into the submit one', () => {
    const { rerender } = render(<ChatComposer onSend={vi.fn()} busy onStop={vi.fn()} placeholder="x" />);
    const stop = screen.getByRole('button', { name: 'Detener' });
    rerender(<ChatComposer onSend={vi.fn()} onStop={vi.fn()} placeholder="x" />);
    expect(screen.getByRole('button', { name: 'Enviar' })).not.toBe(stop);
  });

  it('does not send what was being written when the person presses Detener', async () => {
    const onSend = vi.fn();
    function Harness() {
      const [busy, setBusy] = useState(true);
      return <ChatComposer onSend={onSend} busy={busy} onStop={() => setBusy(false)} placeholder="x" />;
    }
    render(<Harness />);
    await userEvent.type(screen.getByRole('textbox'), 'a medio escribir');
    await userEvent.click(screen.getByRole('button', { name: 'Detener' }));
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('a medio escribir');
  });
});

describe('ChatThread — following the conversation (WO-910)', () => {
  const message = (id: string, kind: 'user' | 'agent' = 'agent') => ({ kind, id, text: id });

  function renderLog() {
    const view = render(<ChatThread {...PROPS} busy items={[message('uno')]} />);
    const log = screen.getByRole('log');
    Object.defineProperty(log, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(log, 'clientHeight', { value: 200, configurable: true });
    // As in a browser, the thread has already taken itself to the end.
    view.rerender(<ChatThread {...PROPS} busy items={[message('uno')]} />);
    return { ...view, log };
  }

  it('leaves the person where they scrolled back to while the agent goes on', () => {
    const { rerender, log } = renderLog();
    log.scrollTop = 100;
    fireEvent.scroll(log);
    rerender(<ChatThread {...PROPS} busy elapsedMs={1000} items={[message('uno'), message('dos')]} />);
    expect(log.scrollTop).toBe(100);
  });

  it('follows again at the bottom, and always after the person writes', () => {
    const { rerender, log } = renderLog();
    log.scrollTop = 800;
    fireEvent.scroll(log);
    rerender(<ChatThread {...PROPS} busy items={[message('uno'), message('dos')]} />);
    expect(log.scrollTop).toBe(1000);
    log.scrollTop = 100;
    fireEvent.scroll(log);
    rerender(<ChatThread {...PROPS} busy items={[message('uno'), message('dos'), message('tres', 'user')]} />);
    expect(log.scrollTop).toBe(1000);
  });

  it('keeps following when the event of its own scroll arrives after the conversation has grown', () => {
    const { rerender, log } = renderLog();
    rerender(<ChatThread {...PROPS} busy items={[message('uno'), message('dos')]} />);
    // The card is drawn before the browser delivers the scroll event: nobody moved.
    Object.defineProperty(log, 'scrollHeight', { value: 1300, configurable: true });
    fireEvent.scroll(log);
    rerender(<ChatThread {...PROPS} items={[message('uno'), message('dos')]} />);
    expect(log.scrollTop).toBe(1300);
  });

  it('keeps following when the browser itself moves the thread down, short of the end', () => {
    const { rerender, log } = renderLog();
    Object.defineProperty(log, 'scrollHeight', { value: 1600, configurable: true });
    // Scroll anchoring, after the messages above were drawn again.
    log.scrollTop = 1100;
    fireEvent.scroll(log);
    rerender(<ChatThread {...PROPS} items={[message('uno'), message('dos')]} />);
    expect(log.scrollTop).toBe(1600);
  });
});

describe('ChatThread — a turn that could not be saved', () => {
  it('says so in words the person can act on, without a retry', () => {
    render(<ChatThread items={[]} busy={false} elapsedMs={0} reasoningChars={0} finishReason="stop" error={{ code: 'transcript_not_saved', message: 'this turn could not be saved' }} onContinue={() => {}} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('No se pudo guardar este turno');
    expect(alert.textContent).toContain('puede no estar cuando vuelvas');
    expect(alert.textContent).not.toContain('could not be saved');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ChatThread — every Construir tool has its words (SDD-152)', () => {
  const show = (toolName: string, status: 'running' | 'done' | 'failed' | 'skipped') =>
    render(
      <ChatThread items={[{ kind: 'activity', id: 'a', toolName, status }]} busy={false} elapsedMs={0} reasoningChars={0} finishReason={null} error={null} />,
    );

  it.each(CONSTRUIR_TOOL_NAMES)('never shows %s by its name', (toolName) => {
    for (const status of ['running', 'done', 'failed', 'skipped'] as const) {
      const { container, unmount } = show(toolName, status);
      expect(container.textContent).not.toContain(toolName);
      expect(container.textContent).not.toContain('otra herramienta');
      expect(container.textContent).not.toContain('Usó una herramienta');
      unmount();
    }
  });

  it('does not show the name of a tool it does not know either', () => {
    const { container } = show('invented_by_the_model', 'done');

    expect(container.textContent).toContain('Usó una herramienta');
    expect(container.textContent).not.toContain('invented_by_the_model');
  });
});
