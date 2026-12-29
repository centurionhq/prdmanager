/**
 * WO-1175 (SDD-163 B-09): the floating bar anchored to the picked element -- where it goes, and how the keyboard
 * walks it.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ElementToolbar, type ToolbarItem } from '../../src/components/ElementToolbar/ElementToolbar';
import { placeToolbar } from '../../src/components/ElementToolbar/place-toolbar';

const bounds = { top: 50, width: 700, height: 600 };
const bar = { width: 300, height: 40 };

describe('placeToolbar', () => {
  it('sits above the element, on its left edge', () => {
    expect(placeToolbar({ x: 100, y: 200, width: 120, height: 40 }, bar, bounds)).toEqual({ left: 100, top: 152, below: false });
  });

  it('goes below when it does not fit above', () => {
    expect(placeToolbar({ x: 100, y: 70, width: 120, height: 40 }, bar, bounds)).toEqual({ left: 100, top: 118, below: true });
  });

  it('never leaves the canvas, on any side', () => {
    expect(placeToolbar({ x: -500, y: 200, width: 10, height: 10 }, bar, bounds).left).toBe(8);
    expect(placeToolbar({ x: 650, y: 200, width: 10, height: 10 }, bar, bounds).left).toBe(392);
    expect(placeToolbar({ x: 0, y: -900, width: 10, height: 10 }, bar, bounds).top).toBe(58);
    expect(placeToolbar({ x: 0, y: 5_000, width: 10, height: 10 }, bar, bounds).top).toBe(552);
    // An element taller than the canvas: neither above nor below fits.
    expect(placeToolbar({ x: 0, y: 60, width: 10, height: 2_000 }, bar, bounds).top).toBe(552);
    expect(placeToolbar({ x: 300, y: 200, width: 10, height: 10 }, { width: 900, height: 40 }, bounds).left).toBe(8);
  });

  it('covers the side with more room when the whole element is in view and the bar fits on neither', () => {
    // A whole screen at 375 px: 35 px free above it and 24 px under it, for a bar of 52.
    const phone = { top: 0, width: 375, height: 261 };
    expect(placeToolbar({ x: 33, y: 43, width: 310, height: 194 }, { width: 330, height: 52 }, phone)).toEqual({ left: 33, top: 8, below: false });
    // With more room under it, it stays under.
    expect(placeToolbar({ x: 33, y: 20, width: 310, height: 194 }, { width: 330, height: 52 }, phone)).toEqual({ left: 33, top: 201, below: true });
  });
});

const items = (over: Partial<Record<string, Partial<ToolbarItem>>> = {}): ToolbarItem[] =>
  [
    { id: 'size', label: 'Tamaño', text: '20', menu: [{ id: 's12', label: '12', onSelect: vi.fn() }, { id: 's20', label: '20', checked: true, onSelect: vi.fn() }] },
    { id: 'bold', label: 'Negrita', text: 'B', pressed: false, onPress: vi.fn() },
    { id: 'link', label: 'Enlace', text: 'E', panel: () => <label>Destino<input /></label> },
    { id: 'lock', label: 'Bloquear elemento', text: 'L', onPress: vi.fn() },
    { id: 'adjust', label: 'Ajustes', text: 'A', unavailable: 'El inspector todavía no está disponible.', onPress: vi.fn() },
  ].map((item) => ({ ...item, ...over[item.id] }));

const show = (props: Partial<Parameters<typeof ElementToolbar>[0]> = {}) =>
  render(<ElementToolbar name="Texto" items={items()} anchor={{ x: 100, y: 200, width: 120, height: 40 }} bounds={bounds} onEscape={() => {}} {...props} />);

const button = (name: string) => screen.getByRole('button', { name });

describe('ElementToolbar', () => {
  it('is a toolbar with one tab stop, walked with the arrows, Home and End', async () => {
    show();
    const toolbar = screen.getByRole('toolbar', { name: 'Editar: Texto' });
    const tabbable = () => within(toolbar).getAllByRole('button').filter((node) => node.tabIndex === 0);
    expect(tabbable()).toEqual([button('Tamaño')]);
    button('Tamaño').focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(button('Negrita'));
    expect(tabbable()).toEqual([button('Negrita')]);
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(button('Ajustes'));
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(button('Tamaño'));
    await userEvent.keyboard('{ArrowLeft}{Home}');
    expect(document.activeElement).toBe(button('Tamaño'));
  });

  it('goes back to the element with Escape, after closing what was open', async () => {
    const onEscape = vi.fn();
    show({ onEscape });
    await userEvent.click(button('Tamaño'));
    expect(screen.getByRole('menu', { name: 'Tamaño' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '20' }));
    await userEvent.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: '12' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button('Tamaño'));
    expect(onEscape).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('runs an option once and closes its menu', async () => {
    const onSelect = vi.fn();
    show({ items: items({ size: { menu: [{ id: 's12', label: '12', onSelect }] } }) });
    await userEvent.click(button('Tamaño'));
    await userEvent.click(screen.getByRole('menuitemradio', { name: '12' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens a panel with its own fields, where the arrows move the caret', async () => {
    show();
    await userEvent.click(button('Enlace'));
    const field = screen.getByLabelText('Destino');
    expect(document.activeElement).toBe(field);
    await userEvent.keyboard('ab{ArrowLeft}c');
    expect((field as HTMLInputElement).value).toBe('acb');
  });

  it('says why something cannot be used, and does not run it', async () => {
    const onPress = vi.fn();
    show({ items: items({ adjust: { onPress } }) });
    const adjust = button('Ajustes');
    expect(adjust.getAttribute('aria-disabled')).toBe('true');
    expect(adjust.getAttribute('title')).toBe('El inspector todavía no está disponible.');
    await userEvent.click(adjust);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('keeps the rest behind «Más controles» on a phone', async () => {
    const onPress = vi.fn();
    show({ compact: true, items: items({ bold: { more: true, onPress }, size: { more: true } }) });
    expect(screen.queryByRole('button', { name: 'Negrita' })).toBeNull();
    await userEvent.click(button('Más controles'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Tamaño' }));
    expect(screen.getByRole('menuitemradio', { name: '12' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(button('Más controles'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Negrita' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('ElementToolbar menu on a short canvas', () => {
  // jsdom lays nothing out: the bar is 40 px tall and the menu would be 300.
  const tall = () => vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'toolbar' ? 40 : 300;
  });

  it.each([
    { y: 200, side: 'under', height: '204px' },
    { y: 350, side: 'over', height: '248px' },
  ])('takes the roomier side and no more than its room when it fits on neither ($side)', async ({ y, side, height }) => {
    const measured = tall();
    show({ anchor: { x: 100, y, width: 120, height: 40 }, bounds: { top: 50, width: 700, height: 400 } });
    await userEvent.click(button('Tamaño'));
    const popover = screen.getByRole('menu').parentElement!;
    expect(popover.dataset.side).toBe(side);
    expect(popover.style.maxHeight).toBe(height);
    measured.mockRestore();
  });
});
