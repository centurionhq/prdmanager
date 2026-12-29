/** Pure row model of the Planta table (SDD-143 D2/D3): one row per initiative of the chosen view. */
import { STATIONS, type FeatureLineDto, type Station } from '@prdm/contracts';

export type PlantaView = 'bc' | 'prd';

export interface PlantaRow {
  readonly feature: FeatureLineDto;
  /** Ids of the BCs a PRD hangs from; empty for BC rows and for PRDs without one. */
  readonly parentIds: readonly string[];
  /** The descendant that is actually stopped, when the row's stop is inherited from it. */
  readonly stoppedBy?: FeatureLineDto;
}

function toPrdRows(features: readonly FeatureLineDto[]): PlantaRow[] {
  const entries = features.flatMap((feature) => [
    { feature, parentId: undefined },
    ...feature.children.map((child) => ({ feature: child, parentId: feature.kind === 'BC' ? feature.id : undefined })),
  ]);
  const prds = entries.filter((entry) => entry.feature.kind === 'PRD');
  const ids = [...new Set(prds.map((entry) => entry.feature.id))];

  return ids.map((id) => {
    const matches = prds.filter((entry) => entry.feature.id === id);
    return {
      feature: matches[0]!.feature,
      parentIds: matches.flatMap((entry) => (entry.parentId === undefined ? [] : [entry.parentId])),
    };
  });
}

/** The feature and every descendant, the feature first. */
function family(feature: FeatureLineDto): readonly FeatureLineDto[] {
  return [feature, ...feature.children.flatMap(family)];
}

/**
 * Core annotates a stop on the nested PRD/FR, not on its BC, and the BC row is the only one drawn for it
 * (SDD-169 D3): the row takes the earliest stop of the whole family, and remembers whose it is.
 */
function toBcRow(feature: FeatureLineDto): PlantaRow {
  const members = family(feature);
  const earliest = STATIONS.find((station) => members.some((member) => member.andonStation === station));
  if (earliest === undefined) return { feature, parentIds: [] };

  const stopped = members.find((member) => member.andonStation === earliest)!;
  return { feature: { ...feature, andonStation: earliest }, parentIds: [], ...(stopped === feature ? {} : { stoppedBy: stopped }) };
}

export function toPlantaRows(features: readonly FeatureLineDto[], view: PlantaView): PlantaRow[] {
  if (view === 'prd') return toPrdRows(features);
  // A stopped PRD/FR/MRD with no business case has no BC row to surface on, so it gets its own (PRD-048).
  return features
    .filter((feature) => feature.kind === 'BC' || feature.andonStation !== undefined)
    .map((feature) => (feature.kind === 'BC' ? toBcRow(feature) : { feature, parentIds: [] }));
}

/**
 * Where the line has this initiative: at its stop while it has one, even if the work went further (same
 * rule as the projects board, SDD-101 D3), otherwise at the furthest station it reached.
 */
export function lineStation(feature: FeatureLineDto): Station {
  return feature.andonStation ?? feature.station;
}

export function isDelivered(row: PlantaRow): boolean {
  return row.feature.station === 'entregado';
}

export function isStopped(row: PlantaRow): boolean {
  return row.feature.andonStation !== undefined;
}

/** A delivered row stays visible while it is stopped or, for a BC, while a PRD/FR of it is not delivered. */
export function isHiddenWithoutHistory(row: PlantaRow, view: PlantaView): boolean {
  if (!isDelivered(row) || isStopped(row)) return false;
  return view !== 'bc' || row.feature.children.every((child) => child.station === 'entregado');
}
