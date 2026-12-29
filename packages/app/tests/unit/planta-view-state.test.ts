import { describe, expect, it } from 'vitest';
import {
  clearFilters,
  parsePlantaViewState,
  resetPageOnChange,
  serializePlantaViewState,
  toggleHistory,
  type PlantaViewState,
} from '../../src/lib/planta-view-state.js';

const DEFAULTS: PlantaViewState = { view: 'bc', history: false, query: '', stations: [], stopped: null, sort: undefined, page: 1 };

const FULL: PlantaViewState = {
  view: 'prd',
  history: true,
  query: 'línea de base ',
  stations: ['construccion', 'entregado'],
  stopped: 'si',
  sort: { key: 'avance', direction: 'desc' },
  page: 3,
};

const parse = (search: string) => parsePlantaViewState(new URLSearchParams(search));

describe('parsePlantaViewState', () => {
  it('returns the defaults for an empty URL', () => {
    expect(parse('')).toEqual(DEFAULTS);
  });

  it('reads every parameter', () => {
    expect(parse('vista=prd&historial=1&q=abc&estacion=producto,construccion&detenida=no&orden=estacion:asc&page=2')).toEqual({
      view: 'prd',
      history: true,
      query: 'abc',
      stations: ['producto', 'construccion'],
      stopped: 'no',
      sort: { key: 'estacion', direction: 'asc' },
      page: 2,
    });
  });

  it.each(['vista=fr', 'historial=true', 'estacion=nada', 'detenida=quizas', 'orden=fecha:asc', 'orden=id:arriba', 'orden=id', 'orden=id:asc:x'])(
    'ignores the invalid parameter %s',
    (search) => {
      expect(parse(search)).toEqual(DEFAULTS);
    },
  );

  it.each(['page=0', 'page=-2', 'page=1.5', 'page=abc', 'page=', 'page=2x', 'page=1e3', 'page=99999999999999999999'])('reads %s as the first page', (search) => {
    expect(parse(search).page).toBe(1);
  });

  it('keeps the valid stations of a partly invalid list, without repeats', () => {
    expect(parse('estacion=nada,producto,producto').stations).toEqual(['producto']);
  });

  it('turns the history on when filtering by entregado (D5)', () => {
    expect(parse('estacion=entregado').history).toBe(true);
  });
});

describe('serializePlantaViewState', () => {
  it('writes nothing for the defaults', () => {
    expect(serializePlantaViewState(DEFAULTS, new URLSearchParams()).toString()).toBe('');
  });

  it('round-trips a full state', () => {
    expect(parsePlantaViewState(serializePlantaViewState(FULL, new URLSearchParams()))).toEqual(FULL);
  });

  it('writes the page only past the first one', () => {
    expect(serializePlantaViewState({ ...DEFAULTS, page: 2 }, new URLSearchParams()).toString()).toBe('page=2');
    expect(serializePlantaViewState(DEFAULTS, new URLSearchParams('page=2')).toString()).toBe('');
  });

  it('keeps foreign parameters, drops stale own ones and leaves the base untouched', () => {
    const base = new URLSearchParams('tab=x&vista=prd&historial=1&q=a&estacion=producto&detenida=si&orden=id:asc&page=4');

    const result = serializePlantaViewState(DEFAULTS, base);

    expect(result.toString()).toBe('tab=x');
    expect(base.get('vista')).toBe('prd');
  });

  it('writes the history when the stations include entregado (D5)', () => {
    const result = serializePlantaViewState({ ...DEFAULTS, stations: ['entregado'] }, new URLSearchParams());

    expect(result.get('historial')).toBe('1');
  });
});

describe('resetPageOnChange', () => {
  const current: PlantaViewState = { ...FULL, stations: ['construccion'] };

  it.each<[string, Partial<PlantaViewState>]>([
    ['view', { view: 'bc' }],
    ['history', { history: false }],
    ['search', { query: 'otra' }],
    ['station filter', { stations: ['producto'] }],
    ['stopped filter', { stopped: null }],
    ['sort direction', { sort: { key: 'avance', direction: 'asc' } }],
    ['sort removal', { sort: undefined }],
  ])('goes back to the first page on a change of %s', (_, change) => {
    const next = { ...current, ...change };

    expect(resetPageOnChange(current, next)).toEqual({ ...next, page: 1 });
    expect(next.page).toBe(3);
  });

  it('keeps the asked page when nothing else changes', () => {
    expect(resetPageOnChange(current, { ...current, page: 4 }).page).toBe(4);
  });

  it('does not take the history implied by the entregado filter as a change', () => {
    const implied: PlantaViewState = { ...FULL, history: false };

    expect(resetPageOnChange(FULL, { ...implied, page: 2 }).page).toBe(2);
  });
});

describe('clearFilters', () => {
  it('clears search and filters but keeps view, history and sort', () => {
    expect(clearFilters(FULL)).toEqual({ ...FULL, query: '', stations: [], stopped: null });
    expect(FULL.stations).toEqual(['construccion', 'entregado']);
  });
});

describe('toggleHistory', () => {
  it('turns the history on', () => {
    expect(toggleHistory(DEFAULTS)).toEqual({ ...DEFAULTS, history: true });
  });

  it('turns the history off and drops the entregado filter (D5)', () => {
    expect(toggleHistory(FULL)).toEqual({ ...FULL, history: false, stations: ['construccion'] });
    expect(FULL.history).toBe(true);
  });
});
