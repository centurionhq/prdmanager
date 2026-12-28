/** WO-943 (SDD-141, canvas `Construir-Diseno-Sistema.dc.html`): choosing the design system of new designs. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DesignSystemPicker, type DesignSystemPickerProps } from '../../src/components/DesignSystemPicker/DesignSystemPicker';

const SYSTEMS = [
  { id: 'centurion', name: 'Centurion', category: 'Producto', theme: 'claro', swatches: ['#17191C', '#1F4FA0'] },
  { id: 'plano', name: 'Plano', category: 'Tableros', theme: 'claro', swatches: ['#FFFFFF'] },
];

function setup(props: Partial<DesignSystemPickerProps> = {}) {
  const onUse = vi.fn();
  render(<DesignSystemPicker systems={SYSTEMS} activeId="centurion" onUse={onUse} {...props} />);
  return { onUse };
}

describe('DesignSystemPicker', () => {
  it('marks the one in use and uses another', async () => {
    const { onUse } = setup();
    expect(screen.getByText('En uso')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usar Centurion' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Usar Plano' }));
    expect(onUse).toHaveBeenCalledWith('plano');
  });

  it('filters by name and category, and says when nothing matches', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Tableros' }));
    expect(screen.queryByText('Centurion')).toBeNull();
    expect(screen.getByText('Plano')).toBeTruthy();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar design system' }), 'zzz');
    expect(screen.getByText('Ningún design system coincide')).toBeTruthy();
  });

  it('gives the reason it cannot be changed', async () => {
    const { onUse } = setup({ disabledReason: 'Sólo quien edita puede cambiarlo.' });
    expect(screen.getByText('Sólo quien edita puede cambiarlo.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Usar Plano' }) as HTMLButtonElement).disabled).toBe(true);
    expect(onUse).not.toHaveBeenCalled();
  });

  it('offers no empty category and writes no separator for what a system does not say', () => {
    setup({ systems: [{ id: 'centurion', name: 'Centurion', category: '', theme: '', swatches: [] }] });
    expect(screen.queryAllByRole('button', { name: '' })).toEqual([]);
    expect(screen.queryByText('·', { exact: false })).toBeNull();
  });

  it('says it does not restyle Centurion', () => {
    setup();
    expect(screen.getByText(/No cambia la interfaz de Centurion/)).toBeTruthy();
  });
});
