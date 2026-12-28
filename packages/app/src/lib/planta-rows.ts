/** Pure row model of the Planta table (SDD-143 D2/D3): one row per initiative of the chosen view. */
import type { FeatureLineDto } from '@prdm/contracts';

export type PlantaView = 'bc' | 'prd';

export interface PlantaRow {
  readonly feature: FeatureLineDto;
  /** Ids of the BCs a PRD hangs from; empty for BC rows and for PRDs without one. */
  readonly parentIds: readonly string[];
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

export function toPlantaRows(features: readonly FeatureLineDto[], view: PlantaView): PlantaRow[] {
  if (view === 'prd') return toPrdRows(features);
  return features.filter((feature) => feature.kind === 'BC').map((feature) => ({ feature, parentIds: [] }));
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
