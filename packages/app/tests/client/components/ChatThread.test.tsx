import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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
    expect(screen.getByText('mystery (no se ejecutó)')).toBeTruthy();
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
