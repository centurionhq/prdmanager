import { describe, expect, it } from 'vitest';
import type { FeatureLineDto } from '@prdm/contracts';
import { applyPlantaView } from '../../src/lib/planta-query.js';
import { parsePlantaViewState } from '../../src/lib/planta-view-state.js';

function line(id: string, title: string, extra: Partial<FeatureLineDto> = {}): FeatureLineDto {
  return {
    id,
    kind: 'BC',
    title,
    status: 'approved',
    station: 'construccion',
    progress: { total: 0, done: 0, stopped: 0 },
    children: [],
    ...extra,
  };
}

const progress = (done: number, total: number) => ({ done, total, stopped: 0 });

const features: readonly FeatureLineDto[] = [
  line('BC-001', 'Entregada vieja', { station: 'entregado', progress: progress(2, 2) }),
  line('BC-002', 'Búsqueda de órdenes', { progress: progress(1, 4) }),
  line('BC-003', 'Zócalo', { station: 'producto' }),
  line('BC-004', 'Alta de cuentas', { station: 'diseno_tecnico', andonStation: 'diseno_tecnico', progress: progress(3, 4) }),
  line('BC-005', 'Entregada detenida', { station: 'entregado', andonStation: 'producto', progress: progress(1, 1) }),
  line('PRD-001', 'Suelto', { kind: 'PRD' }),
];

const apply = (search = '') => applyPlantaView(features, parsePlantaViewState(new URLSearchParams(search)));
const ids = (search = '') => apply(search).rows.map((row) => row.feature.id);

describe('applyPlantaView rows', () => {
  it('orders stopped first, then current, hiding delivered rows without history', () => {
    expect(ids()).toEqual(['BC-004', 'BC-005', 'BC-002', 'BC-003']);
  });

  it('puts delivered rows last when the history is on', () => {
    expect(ids('historial=1')).toEqual(['BC-004', 'BC-005', 'BC-002', 'BC-003', 'BC-001']);
  });

  it('switches to the prd view', () => {
    expect(ids('vista=prd')).toEqual(['PRD-001']);
  });

  it.each(['BUSQUEDA ordenes', 'bc-002'])('searches id and title ignoring case and accents: %s', (query) => {
    expect(ids(`q=${query}`)).toEqual(['BC-002']);
  });

  it('combines search, station and stopped filters', () => {
    expect(ids('estacion=construccion,diseno_tecnico&detenida=si')).toEqual(['BC-004']);
    expect(ids('estacion=construccion,diseno_tecnico&detenida=no')).toEqual(['BC-002']);
    expect(ids('estacion=construccion,diseno_tecnico&detenida=no&q=alta')).toEqual([]);
  });

  it('shows delivered rows when filtering by entregado, even on a state with the history off (D5)', () => {
    const state = { ...parsePlantaViewState(new URLSearchParams()), stations: ['entregado' as const] };

    // BC-005 finished its work but is stopped at Producto: it is there, not in Entregado.
    expect(applyPlantaView(features, state).rows.map((row) => row.feature.id)).toEqual(['BC-001']);
  });

  it.each([
    ['id:desc', ['BC-005', 'BC-004', 'BC-003', 'BC-002', 'BC-001']],
    ['iniciativa:asc', ['BC-004', 'BC-002', 'BC-005', 'BC-001', 'BC-003']],
    ['estacion:asc', ['BC-003', 'BC-005', 'BC-004', 'BC-002', 'BC-001']],
    ['avance:asc', ['BC-002', 'BC-004', 'BC-001', 'BC-005', 'BC-003']],
    ['avance:desc', ['BC-001', 'BC-005', 'BC-004', 'BC-002', 'BC-003']],
    ['detenida:asc', ['BC-005', 'BC-004', 'BC-001', 'BC-002', 'BC-003']],
    ['detenida:desc', ['BC-001', 'BC-002', 'BC-003', 'BC-004', 'BC-005']],
  ])('sorts by %s', (sort, expected) => {
    expect(ids(`historial=1&orden=${sort}`)).toEqual(expected);
  });

  it('sorts ids by their number, not by their digits', () => {
    const many = [line('BC-1000', 'a'), line('BC-999', 'b')];
    const result = applyPlantaView(many, parsePlantaViewState(new URLSearchParams('orden=id:asc')));

    expect(result.rows.map((row) => row.feature.id)).toEqual(['BC-999', 'BC-1000']);
  });

  it('does not mutate its input', () => {
    const before = structuredClone(features);

    apply('historial=1&orden=id:desc');

    expect(features).toEqual(before);
  });
});

describe('applyPlantaView counts', () => {
  const zero = { entrada: 0, caso_negocio: 0, producto: 0, diseno_tecnico: 0, planificacion: 0, construccion: 0, entregado: 0 };

  it('counts the universe as the view plus the history, and the rows the history adds', () => {
    // BC-005 is delivered but stopped: it is on screen already, so the history does not add it.
    expect(apply()).toMatchObject({ total: 4, historyCount: 1 });
    expect(apply('historial=1&q=zocalo')).toMatchObject({ total: 5, historyCount: 1 });
    expect(apply('vista=prd')).toMatchObject({ total: 1, historyCount: 0 });
  });

  it('does not count a delivered BC that stays visible because a child of it is open', () => {
    const open = line('BC-006', 'Entregada con hijo vigente', {
      station: 'entregado',
      children: [line('PRD-002', 'Hijo', { kind: 'PRD' })],
    });
    const state = parsePlantaViewState(new URLSearchParams());
    const off = applyPlantaView([...features, open], state);
    const on = applyPlantaView([...features, open], { ...state, history: true });

    expect(off.historyCount).toBe(on.rows.length - off.rows.length);
    expect(on.historyCount).toBe(off.historyCount);
  });

  it('counts stations ignoring its own filter and including entregado with the history off', () => {
    expect(apply('estacion=producto').stationCounts).toEqual({ ...zero, producto: 2, diseno_tecnico: 1, construccion: 1, entregado: 1 });
  });

  it('applies search and the stopped filter to the station counts', () => {
    expect(apply('detenida=si').stationCounts).toEqual({ ...zero, producto: 1, diseno_tecnico: 1 });
    expect(apply('q=entregada').stationCounts).toEqual({ ...zero, producto: 1, entregado: 1 });
  });

  it('counts in its station a stopped initiative that has no business case (PRD-048)', () => {
    const orphan = line('FR-007', 'Sin caso', { kind: 'FR', station: 'producto', andonStation: 'producto' });
    const result = applyPlantaView([...features, orphan], parsePlantaViewState(new URLSearchParams()));

    expect(result.stoppedByStation).toEqual({ ...zero, producto: 2, diseno_tecnico: 1 });
    expect(result.rows.map((row) => row.feature.id)).toContain('FR-007');
  });

  it('counts the stopped rows of each station, ignoring the station and stopped filters (D1)', () => {
    const expected = { ...zero, producto: 1, diseno_tecnico: 1 };

    expect(apply().stoppedByStation).toEqual(expected);
    expect(apply('estacion=construccion&detenida=no').stoppedByStation).toEqual(expected);
    expect(apply('historial=1&estacion=entregado').stoppedByStation).toEqual(expected);
  });

  it('applies the search and the view to the stopped count of each station', () => {
    expect(apply('q=alta').stoppedByStation).toEqual({ ...zero, diseno_tecnico: 1 });
    expect(apply('vista=prd').stoppedByStation).toEqual(zero);
  });

  it('counts a BC under the station of its stopped child', () => {
    const parent = line('BC-007', 'Con hijo detenido', { children: [line('PRD-002', 'Hijo', { kind: 'PRD', andonStation: 'planificacion' })] });
    const result = applyPlantaView([parent], parsePlantaViewState(new URLSearchParams()));

    expect(result.stoppedByStation).toEqual({ ...zero, planificacion: 1 });
  });

  it('counts stopped values ignoring its own filter but applying the others', () => {
    expect(apply('detenida=si').stoppedCounts).toEqual({ si: 2, no: 2 });
    expect(apply('historial=1&detenida=si').stoppedCounts).toEqual({ si: 2, no: 3 });
    expect(apply('estacion=construccion').stoppedCounts).toEqual({ si: 0, no: 1 });
    expect(apply('q=alta').stoppedCounts).toEqual({ si: 1, no: 0 });
  });
});

describe('applyPlantaView pages (FR-092)', () => {
  const number = (index: number) => `BC-${String(index).padStart(3, '0')}`;
  const many = Array.from({ length: 60 }, (_, index) =>
    line(number(index + 1), `Iniciativa ${index + 1}`, {
      ...(index >= 50 ? { andonStation: 'producto' as const } : {}),
      children: [line(`PRD-${index + 1}`, 'Hijo', { kind: 'PRD' })],
    }),
  );
  const paged = (search = '', features = many) => applyPlantaView(features, parsePlantaViewState(new URLSearchParams(search)));
  const pageIds = (search = '') => paged(search).pageRows.map((row) => row.feature.id);
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => number(from + index));

  it.each([
    ['', 1, range(1, 25)],
    ['&page=2', 2, range(26, 50)],
    ['&page=3', 3, range(51, 60)],
  ])('cuts 25 rows after filtering and ordering: %s', (page, expected, ids) => {
    const search = `orden=id:asc${page}`;

    expect(paged(search)).toMatchObject({ page: expected, filteredTotal: 60 });
    expect(pageIds(search)).toEqual(ids);
  });

  it('brings a page out of range back to the last one', () => {
    expect(paged('orden=id:asc&page=9').page).toBe(3);
    expect(pageIds('orden=id:asc&page=9')).toEqual(range(51, 60));
  });

  it('is on page 1 when nothing matches', () => {
    expect(paged('q=nada&page=4')).toMatchObject({ page: 1, filteredTotal: 0, pageRows: [] });
  });

  it('keeps each PRD inside the row of its BC', () => {
    expect(paged('orden=id:asc&page=2').pageRows[0]!.feature.children.map((child) => child.id)).toEqual(['PRD-26']);
  });

  it('measures everything, not the page', () => {
    const result = paged('page=2');

    expect(result.total).toBe(60);
    expect(result.rows).toHaveLength(60);
    expect(result.stationCounts.producto).toBe(10);
    expect(result.stoppedByStation.producto).toBe(10);
    expect(result.stoppedCounts).toEqual({ si: 10, no: 50 });
  });
});
