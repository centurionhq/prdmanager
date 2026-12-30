/**
 * SDD-171 (PRD-050): la parte pura de la medición de memoria. Los accesos a `/proc`, `/sys` y `docker`
 * viven en `memory-collect.mjs`. Un dato ilegible o ausente es error, nunca 0.
 */

/**
 * Un archivo de cgroup con un solo entero de bytes.
 *
 * @param {string} text
 * @param {string} label nombre del dato, para el error
 */
export function parseByteValue(text, label) {
  const value = text.trim();
  if (!/^\d+$/.test(value)) throw new Error(`${label}: dato ilegible o ausente`);
  return Number(value);
}

/** @param {string} text contenido de `memory.stat` */
export function parseMemoryStat(text) {
  const match = /^inactive_file (\d+)$/m.exec(text);
  if (!match) throw new Error('memory.stat: falta inactive_file');
  return { inactiveFile: Number(match[1]) };
}

/**
 * `memory.current − inactive_file + memory.swap.current`.
 *
 * @param {{ current: string, stat: string, swap: string }} files contenido de los tres archivos
 */
export function containerBytes({ current, stat, swap }) {
  const resident = parseByteValue(current, 'memory.current') - parseMemoryStat(stat).inactiveFile;
  if (resident < 0) throw new Error('memory.current menos inactive_file da un valor negativo');
  return resident + parseByteValue(swap, 'memory.swap.current');
}

/** @param {string} text @param {string} field */
function kibibytes(text, field) {
  const match = new RegExp(`^${field}:\\s+(\\d+) kB$`, 'm').exec(text);
  if (!match) throw new Error(`smaps_rollup: falta ${field}`);
  return Number(match[1]);
}

/**
 * `Pss + SwapPss` en bytes: PSS reparte las páginas compartidas y se puede sumar.
 *
 * @param {string} text contenido de `/proc/<pid>/smaps_rollup`
 */
export function parseSmapsRollup(text) {
  return (kibibytes(text, 'Pss') + kibibytes(text, 'SwapPss')) * 1024;
}
