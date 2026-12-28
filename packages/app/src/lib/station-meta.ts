/** Label, help text and pillar of each of the line's seven stations, shared by every view of the line. */
import type { Station } from '@prdm/contracts';

export interface StationMeta {
  readonly label: string;
  readonly help: string;
  readonly pillar: 'Negocio' | 'Producto' | 'Tecnología' | null;
}

/** WO-455 (SDD-027): `help` names the document that lives in the step, not the condition that lights the
 * station up ("Idea o feedback sin evaluar", not "Llegó sin evaluar"), and it is shown in a `Tooltip`
 * instead of inline under the title -- see `LineBoard`'s own doc comment. */
export const STATION_META: Record<Station, StationMeta> = {
  entrada: { label: 'Entrada', help: 'Idea o feedback sin evaluar', pillar: null },
  caso_negocio: { label: 'Caso de negocio', help: 'El BC: por qué conviene hacerlo', pillar: 'Negocio' },
  producto: { label: 'Producto', help: 'El PRD o FR: qué construimos', pillar: 'Producto' },
  diseno_tecnico: { label: 'Diseño técnico', help: 'El SDD o ADR: cómo lo hacemos', pillar: 'Tecnología' },
  planificacion: { label: 'Planificación', help: 'Órdenes de trabajo generadas, sin arrancar', pillar: 'Tecnología' },
  construccion: { label: 'Construcción', help: 'Órdenes de trabajo en curso', pillar: 'Tecnología' },
  entregado: { label: 'Entregado', help: 'Cerrado, o todas las órdenes resueltas', pillar: null },
};
