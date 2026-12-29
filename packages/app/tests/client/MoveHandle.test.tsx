// @vitest-environment jsdom
/** WO-951: reordering the picked element between its siblings, dragging it or with the arrows and buttons. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoveHandle } from '../../src/components/MoveHandle/MoveHandle.js';
import { siblingsOf } from '../../src/routes/construir/element/element-source.js';

afterEach(cleanup);

const box = (y: number) => ({ x: 0, y, width: 100, height: 20 });
const OTHERS = [
  { name: 'el título', box: box(0) },
  { name: 'la tabla', box: box(80) },
  { name: 'el párrafo', box: box(120) },
];

function setup() {
  const onMove = vi.fn();
  render(<MoveHandle name="«Avisar»" box={box(40)} others={OTHERS} at={1} onMove={onMove} />);
  return { onMove, grip: screen.getByRole('button', { name: /^Mover «Avisar»/ }) };
}

describe('MoveHandle', () => {
  it('marks where it would stay while dragged, and saves on letting go', () => {
    const { onMove, grip } = setup();
    fireEvent.pointerDown(grip, { clientX: 0, clientY: 100 });
    fireEvent.pointerMove(grip, { clientX: 0, clientY: 150 });
    expect(screen.getByText('Después de la tabla')).toBeTruthy();
    fireEvent.pointerUp(grip, { clientX: 0, clientY: 150 });
    expect(onMove).toHaveBeenCalledWith(2);
  });

  it('saves nothing when it is let go where it was', () => {
    const { onMove, grip } = setup();
    fireEvent.pointerDown(grip, { clientX: 0, clientY: 100 });
    fireEvent.pointerMove(grip, { clientX: 0, clientY: 104 });
    fireEvent.pointerUp(grip, { clientX: 0, clientY: 104 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it('moves with the arrows, saves on Enter and gives up on Escape', () => {
    const { onMove, grip } = setup();
    fireEvent.keyDown(grip, { key: 'ArrowUp' });
    expect(screen.getByText('Antes del título')).toBeTruthy();
    fireEvent.keyDown(grip, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Moviendo «Avisar»' })).toBeNull();
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    fireEvent.keyDown(grip, { key: 'Enter' });
    expect(onMove).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('a press without dragging opens the buttons, which do the same', () => {
    const { onMove, grip } = setup();
    fireEvent.pointerDown(grip, { clientX: 0, clientY: 100 });
    fireEvent.pointerUp(grip, { clientX: 0, clientY: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Bajar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMove).toHaveBeenCalledWith(2);
  });
});

describe('siblingsOf', () => {
  const source = '<!doctype html><html><head></head><body><h1 data-cn-id="a">T</h1>\n<button data-cn-id="b">Avisar</button>\n<table data-cn-id="c"></table></body></html>';

  it('lists what the element can change places with, and where it is among them', () => {
    expect(siblingsOf(source, 'b')).toEqual({ at: 1, others: [{ id: 'a', name: 'el título' }, { id: 'c', name: 'la tabla' }] });
  });

  it('is nothing for an element that is not there', () => {
    expect(siblingsOf(source, 'z')).toBeNull();
  });
});

describe('MoveHandle while dragging', () => {
  it('says to let go, offers no buttons and Escape gives it up', () => {
    const { onMove, grip } = setup();
    fireEvent.pointerDown(grip, { clientX: 0, clientY: 100 });
    fireEvent.pointerMove(grip, { clientX: 0, clientY: 150 });
    expect(screen.getByText('Soltá para guardar, Esc cancela')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    fireEvent.keyDown(grip, { key: 'Escape' });
    fireEvent.pointerUp(grip, { clientX: 0, clientY: 150 });
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe('MoveHandle without a pointer or keys', () => {
  it('opens the buttons when it is activated by assistive technology', () => {
    const { grip } = setup();
    fireEvent.click(grip, { detail: 0 });
    expect(screen.getByRole('group', { name: 'Moviendo «Avisar»' })).toBeTruthy();
  });
});
