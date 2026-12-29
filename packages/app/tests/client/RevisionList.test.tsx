/** WO-944 (SDD-141): the history of a design: list, look at one and restore it as a new revision. */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RevisionList, type RevisionListProps } from '../../src/routes/construir/RevisionList';

const revision = (number: number, origin: 'agent' | 'manual' | 'restore', summary: string) => ({ number, origin, summary, createdBy: 'u1', createdAt: '2026-12-28T10:30:00Z', files: [] });
const REVISIONS = [revision(1, 'agent', 'Primera pantalla'), revision(2, 'manual', 'Cambia el título'), revision(3, 'restore', 'Vuelve a la 1')];

function setup(props: Partial<RevisionListProps> = {}) {
  const handlers = { onView: vi.fn(), onRestore: vi.fn() };
  render(<RevisionList revisions={REVISIONS} current={3} viewing={null} {...handlers} {...props} />);
  return handlers;
}

const item = (number: number) => screen.getByRole('listitem', { name: `Versión ${number}` });

describe('RevisionList', () => {
  it('shows the newest first, with what was asked, who made it and when', () => {
    setup();
    expect(screen.getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['Versión 3', 'Versión 2', 'Versión 1']);
    expect(item(1).textContent).toContain('Primera pantalla');
    expect(item(1).textContent).toContain('Agente · 28/12/2026, 10:30');
    expect(item(2).textContent).toContain('A mano');
    expect(item(3).textContent).toContain('Restauración');
    expect(item(3).textContent).toContain('Actual');
  });

  it('looks at an earlier one and goes back to the current', async () => {
    const { onView } = setup();
    await userEvent.click(within(item(1)).getByRole('button', { name: 'Ver versión 1' }));
    expect(onView).toHaveBeenCalledWith(1);
    await userEvent.click(within(item(3)).getByRole('button', { name: 'Ver versión 3' }));
    expect(onView).toHaveBeenLastCalledWith(null);
  });

  it('restores an earlier one, never the current', async () => {
    const { onRestore } = setup({ viewing: 1 });
    expect(within(item(1)).getByRole('button', { name: 'Ver versión 1' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(within(item(1)).getByRole('button', { name: 'Restaurar versión 1' }));
    expect(onRestore).toHaveBeenCalledWith(1);
    expect(within(item(3)).queryByRole('button', { name: /Restaurar/ })).toBeNull();
    expect(screen.getByText(/crea una versión nueva/)).toBeTruthy();
  });

  it('blocks a second restore and says what failed', () => {
    setup({ pending: true, error: 'El diseño cambió desde entonces.' });
    expect((screen.getByRole('button', { name: 'Restaurar versión 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('El diseño cambió');
  });

  it('offers no restore to whoever cannot edit', () => {
    setup({ canRestore: false });
    expect(screen.queryByRole('button', { name: /Restaurar/ })).toBeNull();
  });

  it('says there is nothing yet', () => {
    setup({ revisions: [], current: 0 });
    expect(screen.getByText('Todavía no hay versiones')).toBeTruthy();
  });
});
