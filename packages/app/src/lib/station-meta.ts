/** Label, help text and pillar of each of the line's seven stations, shared by every view of the line. */
import type { Station } from '@prdm/contracts';
import { plantaLineMessages } from './planta-line.messages.js';

export interface StationMeta {
  readonly label: string;
  readonly help: string;
  readonly pillar: 'Negocio' | 'Producto' | 'Tecnología' | null;
}

/** Label and help are getters, so they are read in the locale current at render time. */
function stationMeta(station: Station, pillar: StationMeta['pillar']): StationMeta {
  return {
    get label() {
      return plantaLineMessages().stations[station].label;
    },
    get help() {
      return plantaLineMessages().stations[station].help;
    },
    pillar,
  };
}

/** WO-455 (SDD-027): `help` names the document that lives in the step, not the condition that lights the
 * station up ("Idea o feedback sin evaluar", not "Llegó sin evaluar"), and it is shown in a `Tooltip`
 * instead of inline under the title -- see `PlantaRail`. */
export const STATION_META: Record<Station, StationMeta> = {
  entrada: stationMeta('entrada', null),
  caso_negocio: stationMeta('caso_negocio', 'Negocio'),
  producto: stationMeta('producto', 'Producto'),
  diseno_tecnico: stationMeta('diseno_tecnico', 'Tecnología'),
  planificacion: stationMeta('planificacion', 'Tecnología'),
  construccion: stationMeta('construccion', 'Tecnología'),
  entregado: stationMeta('entregado', null),
};
