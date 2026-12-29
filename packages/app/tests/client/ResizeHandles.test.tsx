/** WO-951: resizing by the corners, and with the arrows where nothing can be dragged. */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ResizeHandles } from '../../src/components/ResizeHandles/ResizeHandles.js';

const BOX = { x: 10, y: 20, width: 100, height: 50 };

function setup() {
  const onPreview = vi.fn();
  const onResize = vi.fn();
  render(<ResizeHandles box={BOX} scale={0.5} onPreview={onPreview} onResize={onResize} />);
  return { onPreview, onResize, handle: screen.getByRole('button', { name: /^Redimensionar: 200 por 100/ }) };
}

describe('ResizeHandles', () => {
  it('previews while a corner is dragged and saves the size on letting go, in the pixels of the screen', () => {
    const { onPreview, onResize, handle } = setup();
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(handle, { clientX: 10, clientY: 5 });
    expect(onPreview).toHaveBeenLastCalledWith({ width: 220, height: 110 });
    fireEvent.pointerUp(handle, { clientX: 10, clientY: 5 });
    expect(onResize).toHaveBeenCalledWith({ width: 220, height: 110 });
  });

  it('saves nothing for a press that moved nothing', () => {
    const { onResize, handle } = setup();
    fireEvent.pointerDown(handle, { clientX: 3, clientY: 3 });
    fireEvent.pointerUp(handle, { clientX: 3, clientY: 3 });
    expect(onResize).not.toHaveBeenCalled();
  });

  it('resizes with the arrows, saves on Enter and gives up on Escape', () => {
    const { onPreview, onResize, handle } = setup();
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(onResize).toHaveBeenCalledWith({ width: 201, height: 110 });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    fireEvent.keyDown(handle, { key: 'Escape' });
    expect(onPreview).toHaveBeenLastCalledWith(null);
    expect(onResize).toHaveBeenCalledTimes(1);
  });
});
