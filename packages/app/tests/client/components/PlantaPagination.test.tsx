// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlantaPagination } from '../../../src/components/PlantaPagination/PlantaPagination.js';

afterEach(cleanup);

function renderPager(page: number, total: number) {
  const onPageChange = vi.fn();
  render(<PlantaPagination page={page} pageSize={25} total={total} onPageChange={onPageChange} />);
  return onPageChange;
}

const previous = () => screen.getByRole('button', { name: 'Anterior' });
const next = () => screen.getByRole('button', { name: 'Siguiente' });

describe('PlantaPagination (FR-092)', () => {
  it.each([0, 1, 25])('draws nothing with %s initiatives', (total) => {
    renderPager(1, total);

    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it.each([
    [1, 47, '1–25 de 47 iniciativas'],
    [2, 47, '26–47 de 47 iniciativas'],
    [2, 100, '26–50 de 100 iniciativas'],
  ])('says the range of page %s of %s', (page, total, range) => {
    renderPager(page, total);

    expect(screen.getByRole('navigation', { name: 'Páginas de la línea' }).textContent).toContain(range);
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('announces the range when the page changes, without being a second status on the screen', () => {
    const { rerender } = render(<PlantaPagination page={1} pageSize={25} total={47} onPageChange={vi.fn()} />);
    const region = screen.getByText('1–25 de 47 iniciativas');

    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('aria-atomic')).toBe('true');
    expect(screen.queryByRole('status')).toBeNull();

    rerender(<PlantaPagination page={2} pageSize={25} total={47} onPageChange={vi.fn()} />);

    // The same node changes its text: a region that is replaced announces nothing.
    expect(region.textContent).toBe('26–47 de 47 iniciativas');
  });

  it('disables Anterior on the first page, and Siguiente moves on', async () => {
    const onPageChange = renderPager(1, 47);

    expect(previous().getAttribute('aria-disabled')).toBe('true');
    expect(next().getAttribute('aria-disabled')).toBe('false');
    await userEvent.click(previous());
    await userEvent.click(next());

    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('disables Siguiente on the last page, and Anterior goes back', async () => {
    const onPageChange = renderPager(2, 47);

    expect(next().getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(next());
    await userEvent.click(previous());

    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(1);
  });
});
