/** WO-1016 (SDD-153, canvas `Construir-Sistema-Editar.dc.html`): the colors of a system, with their contrast. */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ColorTokens } from '../../src/components/ColorTokens/ColorTokens';
import { contrastWarnings } from '../../src/components/ColorTokens/contrast-report';
import { resolveToken } from '../../src/components/ColorTokens/token-values';

const COLORS = {
  light: { '--bg': '#FFFFFF', '--text': '#17191C', '--warning': '#F5C400', '--link': 'var(--text)', '--odd': 'oklch(50% 0.1 200)' },
  dark: { '--bg': '#17191C', '--text': '#E9ECEB' },
};

const row = (name: string) => within(screen.getByRole('list', { name: 'Colores' })).getByText(name).closest('li')!;

describe('ColorTokens', () => {
  it('writes the contrast of each color on the background of the system, without judging backgrounds', () => {
    render(<ColorTokens colors={COLORS} />);
    expect(row('text').textContent).toContain('17,6:1 · cumple AA');
    expect(row('link').textContent).toContain('cumple AA');
    expect(row('warning').textContent).toContain('no alcanza');
    expect(row('bg').textContent).toContain('fondo o borde');
    expect(row('odd').textContent).toContain('no se puede calcular');
    expect(screen.queryByRole('button', { name: 'Editar text' })).toBeNull();
  });

  it('edits both themes with the keyboard and saves what was written', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ColorTokens colors={COLORS} onSave={onSave} />);
    screen.getByRole('button', { name: 'Editar text' }).focus();
    await userEvent.keyboard('{Enter}');
    const light = screen.getByRole('textbox', { name: 'Claro' });
    await userEvent.clear(light);
    await userEvent.type(light, '#000000{Enter}');
    expect(onSave).toHaveBeenCalledWith({ light: { ...COLORS.light, '--text': '#000000' }, dark: COLORS.dark });
    expect(screen.queryByRole('textbox', { name: 'Claro' })).toBeNull();
  });

  it('keeps what was written and says why by the field when the server refuses it', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('El servidor rechazó el valor'));
    render(<ColorTokens colors={COLORS} onSave={onSave} />);
    await userEvent.click(screen.getByRole('button', { name: 'Editar text' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Claro' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Claro' }), 'url(x){Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe('El servidor rechazó el valor');
    expect((screen.getByRole('textbox', { name: 'Claro' }) as HTMLInputElement).value).toBe('url(x)');
  });

  it('puts the refusal by the field that was changed', async () => {
    const user = userEvent.setup();
    render(<ColorTokens colors={{ light: { '--fg': '#111111' }, dark: {} }} onSave={vi.fn().mockRejectedValue(new Error('no admitido'))} />);
    await user.click(screen.getByRole('button', { name: 'Editar fg' }));
    await user.clear(screen.getByRole('textbox', { name: 'Claro' }));
    await user.type(screen.getByRole('textbox', { name: 'Claro' }), 'url(x)');
    await user.click(screen.getByRole('button', { name: 'Guardar versión' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: 'Claro' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Oscuro' }).getAttribute('aria-invalid')).not.toBe('true');
  });

  it('warns of low contrast and offers a readable value', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ColorTokens colors={COLORS} onSave={onSave} />);
    expect(screen.getByRole('status').textContent).toContain('«warning» no alcanza como texto');
    await userEvent.click(screen.getByRole('button', { name: /^Usar #/ }));
    expect(onSave.mock.calls[0]![0].light['--warning']).not.toBe('#F5C400');
    // The dark theme only inherited it, and it read well there: it stays as it was.
    expect(onSave.mock.calls[0]![0].dark['--warning']).toBe('#F5C400');
    expect(contrastWarnings(onSave.mock.calls[0]![0])).toEqual([]);
    expect(contrastWarnings(COLORS)).toEqual(['1 color no alcanza contraste AA («warning»).']);
  });

  it('paints only what the grammar accepts, reading variables from the system', () => {
    expect(resolveToken('color', 'var(--a)', { '--a': '#123456' })).toBe('#123456');
    expect(resolveToken('color', 'var(--a)', { '--a': 'var(--a)' })).toBeNull();
    expect(resolveToken('color', 'var(--missing)', {})).toBeNull();
    expect(resolveToken('color', 'url(https://x.test)', {})).toBeNull();
    expect(resolveToken('color', 'var(--constructor)', {})).toBeNull();
  });
});
