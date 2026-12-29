/** WO-1106 (SDD-156, PRD-046 R17): a freehand sketch that comes out as an SVG made of numbers only. */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SketchPad, sketchSvg } from '../../src/components/SketchPad/SketchPad';

const surface = () => screen.getByRole('img', { name: 'Boceto' });
const pointer = (type: string, x: number, y: number) => fireEvent(surface(), new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
const stroke = (from: number, to: number) => {
  pointer('pointerdown', from, from);
  pointer('pointermove', to, to);
  pointer('pointerup', to, to);
};
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('SketchPad', () => {
  it('draws, undoes, clears, and attaches only when there is something', async () => {
    const onAttach = vi.fn();
    render(<SketchPad onAttach={onAttach} onClose={() => {}} />);
    expect(button('Adjuntar al mensaje').disabled).toBe(true);

    stroke(10, 20);
    stroke(30, 40);
    expect(surface().querySelectorAll('polyline')).toHaveLength(2);
    await userEvent.click(button('Deshacer'));
    expect(surface().querySelectorAll('polyline')).toHaveLength(1);
    await userEvent.click(button('Adjuntar al mensaje'));
    expect(onAttach).toHaveBeenCalledWith(sketchSvg([[[10, 10], [20, 20]]]));
    await userEvent.click(button('Borrar todo'));
    expect(surface().querySelectorAll('polyline')).toHaveLength(0);
  });

  it('does not draw by just moving over it, and closes with Escape', async () => {
    const onClose = vi.fn();
    render(<SketchPad onAttach={() => {}} onClose={onClose} />);
    pointer('pointermove', 5, 5);
    expect(surface().querySelector('polyline')).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('writes a standalone SVG with no script, link or text', () => {
    const svg = sketchSvg([[[1, 2], [3, 4]]]);
    expect(svg).toContain('<polyline points="1,2 3,4"');
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).not.toMatch(/script|href|<text|on\w+=/i);
  });
});
