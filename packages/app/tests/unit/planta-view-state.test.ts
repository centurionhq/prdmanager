import { describe, expect, it } from 'vitest';
import {
  clearFilters,
  parsePlantaViewState,
  serializePlantaViewState,
  toggleHistory,
  type PlantaViewState,
} from '../../src/lib/planta-view-state.js';

const DEFAULTS: PlantaViewState = { view: 'bc', history: false, query: '', stations: [], stopped: null, sort: undefined };

const FULL: PlantaViewState = {
  view: 'prd',
  history: true,
  query: 'línea de base ',
  stations: ['construccion', 'entregado'],
  stopped: 'si',
  sort: { key: 'avance', direction: 'desc' },
};

const parse = (search: string) => parsePlantaViewState(new URLSearchParams(search));

describe('parsePlantaViewState', () => {
  it('returns the defaults for an empty URL', () => {
    expect(parse('')).toEqual(DEFAULTS);
  });

  it('reads every parameter', () => {
    expect(parse('vista=prd&historial=1&q=abc&estacion=producto,construccion&detenida=no&orden=estacion:asc')).toEqual({
      view: 'prd',
      history: true,
      query: 'abc',
      stations: ['producto', 'construccion'],
      stopped: 'no',
      sort: { key: 'estacion', direction: 'asc' },
    });
  });

  it.each(['vista=fr', 'historial=true', 'estacion=nada', 'detenida=quizas', 'orden=fecha:asc', 'orden=id:arriba', 'orden=id', 'orden=id:asc:x'])(
    'ignores the invalid parameter %s',
    (search) => {
      expect(parse(search)).toEqual(DEFAULTS);
    },
  );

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

  it('keeps foreign parameters, drops stale own ones and leaves the base untouched', () => {
    const base = new URLSearchParams('tab=x&vista=prd&historial=1&q=a&estacion=producto&detenida=si&orden=id:asc');

    const result = serializePlantaViewState(DEFAULTS, base);

    expect(result.toString()).toBe('tab=x');
    expect(base.get('vista')).toBe('prd');
  });

  it('writes the history when the stations include entregado (D5)', () => {
    const result = serializePlantaViewState({ ...DEFAULTS, stations: ['entregado'] }, new URLSearchParams());

    expect(result.get('historial')).toBe('1');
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
