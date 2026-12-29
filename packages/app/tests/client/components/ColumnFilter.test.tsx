import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColumnFilter as ExportedColumnFilter } from '../../../src/components';
import { ColumnFilter, type ColumnFilterOption } from '../../../src/components/ColumnFilter/ColumnFilter';

const OPTIONS: readonly ColumnFilterOption[] = [
  { value: 'producto', label: 'Producto', count: 2 },
  { value: 'construccion', label: 'Construcción', count: 5 },
  { value: 'entregado', label: 'Entregado', count: 0 },
];

function Harness({ initial = [], onChange }: { readonly initial?: readonly string[]; readonly onChange?: (next: readonly string[]) => void }): ReactElement {
  const [selected, setSelected] = useState<readonly string[]>(initial);
  return (
    <div>
      <ColumnFilter
        label="Estación"
        options={OPTIONS}
        selected={selected}
        onChange={(next) => {
          setSelected(next);
          onChange?.(next);
        }}
      />
      <p>Texto de afuera</p>
      <button type="button">Otro control</button>
    </div>
  );
}

const trigger = (): HTMLElement => screen.getByRole('button', { name: /^Filtrar por estación/ });
const box = (name: RegExp): HTMLInputElement => screen.getByRole('checkbox', { name }) as HTMLInputElement;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ColumnFilter', () => {
  it('is exported from the design system barrel', () => {
    expect(ExportedColumnFilter).toBe(ColumnFilter);
  });

  it('starts closed, with a name that states no filter is active', () => {
    render(<Harness />);
    expect(trigger().getAttribute('aria-label')).toBe('Filtrar por estación');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('says the active filter in the button name, in option order', () => {
    render(<Harness initial={['construccion', 'producto']} />);
    expect(trigger().getAttribute('aria-label')).toBe('Filtrar por estación: Producto, Construcción');
  });

  it('shows the number of selected values as text, not only as color', () => {
    render(<Harness initial={['construccion', 'producto']} />);
    expect(trigger().textContent).toBe('2');
  });

  it('opens a labelled panel of checkboxes with a count each, controlled by the button', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['producto']} />);
    await user.click(trigger());

    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('group', { name: 'Filtro de estación' });
    expect(trigger().getAttribute('aria-controls')).toBe(panel.id);
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(box(/Producto\s*2/).checked).toBe(true);
    expect(box(/Construcción\s*5/).checked).toBe(false);
    expect(box(/Entregado\s*0/).checked).toBe(false);
  });

  it('selects several values without closing the panel, and unselects', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());

    await user.click(box(/Construcción/));
    await user.click(box(/Producto/));
    expect(onChange).toHaveBeenLastCalledWith(['producto', 'construccion']);

    await user.click(box(/Construcción/));
    expect(onChange).toHaveBeenLastCalledWith(['producto']);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
  });

  it('does not mutate the received selection', async () => {
    const user = userEvent.setup();
    const selected = Object.freeze(['producto']);
    const onChange = vi.fn();
    render(<ColumnFilter label="Estación" options={OPTIONS} selected={selected} onChange={onChange} />);
    await user.click(trigger());
    await user.click(box(/Construcción/));
    expect(onChange).toHaveBeenCalledWith(['producto', 'construccion']);
    expect(selected).toEqual(['producto']);
  });

  it('closes when the button is pressed again', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('works with the keyboard alone and returns the focus to the button on Escape', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(document.activeElement).toBe(box(/Producto/));
    await user.keyboard(' ');
    expect(onChange).toHaveBeenCalledWith(['producto']);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('closes on a click outside and returns the focus to the button', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(box(/Producto/));
    await user.click(screen.getByText('Texto de afuera'));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('closes on a click on another control without stealing its focus', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    const other = screen.getByRole('button', { name: 'Otro control' });
    await user.click(other);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('closes when the focus tabs out of the panel', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Otro control' }));
  });

  it('ignores Escape while closed', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const other = screen.getByRole('button', { name: 'Otro control' });
    other.focus();
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(other);
  });

  it.each([
    { right: 420, aligned: true },
    { right: 300, aligned: false },
  ])('aligns the panel to the end only when it would overflow the viewport (right=$right)', async ({ right, aligned }) => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(375);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ right } as DOMRect);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    expect(screen.getByRole('group', { name: 'Filtro de estación' }).className.includes('panelEnd')).toBe(aligned);
  });

  it('gives the button a 44px target below the mobile breakpoint, using tokens only', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../../src/components/ColumnFilter/ColumnFilter.module.css'), 'utf8');
    expect(css).toMatch(/@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*\.trigger\s*\{[^}]*min-width:\s*var\(--hit-target\);[^}]*min-height:\s*var\(--hit-target\)/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
