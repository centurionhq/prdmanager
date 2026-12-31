/**
 * The Árbol's recorte (SDD-187): type, state, drift, text and «sin código», all of it in the URL so a link
 * opens the same view. A filter whose data the server has not answered with is not applied.
 */
import type { TreeNode } from '@prdm/core';
import { arbolMessages } from './arbol.messages.js';
import { flattenFeatures, type FeatureHierarchy } from './feature-hierarchy.js';
import { filterForest, matchesQuery, normalizeQuery } from './tree-search.js';

export const TYPE_FILTERS = ['BC', 'PRD', 'FR', 'MRD'] as const;
export const STATE_FILTERS = ['abierta', 'cerrada'] as const;
export const DRIFT_FILTERS = ['con', 'sin'] as const;

export interface FeatureFilters {
  readonly tipo: (typeof TYPE_FILTERS)[number] | null;
  readonly estado: (typeof STATE_FILTERS)[number] | null;
  readonly drift: (typeof DRIFT_FILTERS)[number] | null;
  readonly q: string;
  readonly sinCodigo: boolean;
}

export interface FilterData {
  readonly driftRefs: ReadonlySet<string> | null;
  /** The features without code; `null` when the server does not say. */
  readonly orphanRefs: ReadonlySet<string> | null;
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return allowed.find((candidate) => candidate === value) ?? null;
}

export function readFilters(params: URLSearchParams): FeatureFilters {
  return {
    tipo: oneOf(params.get('tipo'), TYPE_FILTERS),
    estado: oneOf(params.get('estado'), STATE_FILTERS),
    drift: oneOf(params.get('drift'), DRIFT_FILTERS),
    q: params.get('q') ?? '',
    sinCodigo: params.get('sinCodigo') === '1',
  };
}

export function writeFilters(params: URLSearchParams, patch: Partial<FeatureFilters>): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(patch)) {
    const text = value === true ? '1' : typeof value === 'string' ? value : '';
    if (text.trim() === '') next.delete(key);
    else next.set(key, text);
  }
  return next;
}

/** The filters that can actually be applied with the data at hand. */
function applicable(filters: FeatureFilters, data: FilterData): FeatureFilters {
  return { ...filters, drift: data.driftRefs ? filters.drift : null, sinCodigo: filters.sinCodigo && data.orphanRefs !== null };
}

/** The active recorte in words; empty when nothing is filtered. */
export function describeFilters(filters: FeatureFilters, data: FilterData): readonly string[] {
  const active = applicable(filters, data);
  const t = arbolMessages();
  return [
    active.q.trim() ? `q=${active.q.trim()}` : null,
    active.tipo ? t.filterType(active.tipo) : null,
    active.estado ? t.filterState[active.estado] : null,
    active.drift ? t.filterDrift[active.drift] : null,
    active.sinCodigo ? t.filterNoCode : null,
  ].filter((part): part is string => part !== null);
}

export interface FilterResult {
  /** The hierarchy with what matches, plus the ancestors that keep it in place. */
  readonly hierarchy: FeatureHierarchy;
  /** The refs that match, ancestors kept only for context left out. */
  readonly matches: readonly string[];
}

export function filterHierarchy(hierarchy: FeatureHierarchy, filters: FeatureFilters, data: FilterData): FilterResult {
  const active = applicable(filters, data);
  const needle = normalizeQuery(active.q).trim();
  const matches = (node: TreeNode): boolean =>
    (!active.tipo || node.kind === active.tipo) &&
    (!active.estado || (node.status === 'closed') === (active.estado === 'cerrada')) &&
    (!active.drift || data.driftRefs!.has(node.ref) === (active.drift === 'con')) &&
    (!active.sinCodigo || data.orphanRefs!.has(node.ref)) &&
    (!needle || matchesQuery(node, needle));
  const all = [...flattenFeatures(hierarchy.initiatives), ...flattenFeatures(hierarchy.unassigned)];
  return {
    hierarchy: describeFilters(filters, data).length === 0 ? hierarchy : { initiatives: filterForest(hierarchy.initiatives, matches), unassigned: filterForest(hierarchy.unassigned, matches) },
    matches: all.filter(matches).map((node) => node.ref),
  };
}

export interface ProjectProportion {
  readonly total: number;
  readonly closed: number;
  readonly open: number;
  /** Open and without code, taken out of `open`; `null` when the server does not say. */
  readonly withoutCode: number | null;
}

export function projectProportion(hierarchy: FeatureHierarchy, orphanRefs: ReadonlySet<string> | null): ProjectProportion {
  const all = [...flattenFeatures(hierarchy.initiatives), ...flattenFeatures(hierarchy.unassigned)];
  const stillOpen = all.filter((node) => node.status !== 'closed');
  const withoutCode = orphanRefs ? stillOpen.filter((node) => orphanRefs.has(node.ref)).length : null;
  return { total: all.length, closed: all.length - stillOpen.length, open: stillOpen.length - (withoutCode ?? 0), withoutCode };
}
