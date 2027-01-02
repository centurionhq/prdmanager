import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RoleCapabilities } from '../../../src/components/RoleCapabilities/RoleCapabilities.js';

describe('RoleCapabilities', () => {
  it('shows the table PRD-056 lists, computed from the permission matrix', () => {
    render(<RoleCapabilities />);

    const table = screen.getByRole('table', { name: 'Qué puede hacer cada rol' });
    const rows = within(table)
      .getAllByRole('row')
      .map((row) => Array.from(row.querySelectorAll('th, td'), (cell) => cell.textContent?.replace('—', '')));

    expect(rows).toEqual([
      ['Qué puede hacer', 'Administrador', 'Editor', 'Developer', 'Comentarista', 'Lector'],
      ['Ver', 'Sí', 'Sí', 'Sí', 'Sí', 'Sí'],
      ['Comentar', 'Sí', 'Sí', 'Sí', 'Sí', 'No'],
      ['Editar documentos', 'Sí', 'Sí', 'No', 'No', 'No'],
      ['Publicar', 'Sí', 'No', 'No', 'No', 'No'],
      ['Tomar órdenes de trabajo', 'Sí', 'Sí', 'Sí', 'No', 'No'],
      ['Reconocer drift', 'Sí', 'No', 'No', 'No', 'No'],
      ['Cerrar features', 'Sí', 'No', 'No', 'No', 'No'],
      ['Gestionar miembros', 'Sí', 'No', 'No', 'No', 'No'],
    ]);
  });

  it('lets a keyboard user scroll the table on a narrow screen', () => {
    render(<RoleCapabilities />);

    expect(screen.getByRole('region', { name: 'Qué puede hacer cada rol' }).getAttribute('tabindex')).toBe('0');
  });
});
