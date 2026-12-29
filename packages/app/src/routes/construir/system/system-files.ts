/** What a design system card reads of attached files and of proposed values. */
import { DESIGN_SYSTEM_UPLOAD, type DesignSystemChanges, type DesignSystemFile } from '@prdm/contracts';
import type { FileReading } from '../../../api/design-system.js';
import { tokenLabel } from '../../../components/ColorTokens/token-values.js';

export const base64 = async (file: Blob): Promise<string> => {
  if (file.size > DESIGN_SYSTEM_UPLOAD.maxArchiveBytes) throw new Error('El archivo supera el tope de 1 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};

/** A name the server takes: it only labels what was read. */
export const safeName = (name: string): string => name.replace(/[^\w. -]/g, '_').slice(-100);

export async function readFiles(files: readonly File[]): Promise<DesignSystemFile[]> {
  if (files.length > DESIGN_SYSTEM_UPLOAD.maxFiles) throw new Error(`Son hasta ${DESIGN_SYSTEM_UPLOAD.maxFiles} archivos.`);
  const tooLarge = new Error('Un archivo de texto es demasiado grande.');
  if (files.some((file) => file.size > 4 * DESIGN_SYSTEM_UPLOAD.maxChars)) throw tooLarge;
  const read = await Promise.all(files.map(async (file) => ({ name: safeName(file.name), content: await file.text() })));
  if (read.some((file) => file.content.length > DESIGN_SYSTEM_UPLOAD.maxChars)) throw tooLarge;
  return read;
}

type Counts = Pick<FileReading, 'colors' | 'typography' | 'spacing' | 'radius' | 'shadow' | 'prose'>;

const COUNTED: readonly (readonly [keyof Omit<Counts, 'prose'>, string, string])[] = [
  ['colors', 'color', 'colores'],
  ['typography', 'de tipografía', 'de tipografía'],
  ['spacing', 'espaciado', 'espaciados'],
  ['radius', 'radio', 'radios'],
  ['shadow', 'sombra', 'sombras'],
];

export function summaryOf(counts: Counts): string {
  const parts = COUNTED.flatMap(([key, one, many]) => (counts[key] > 0 ? [`${counts[key]} ${counts[key] === 1 ? one : many}`] : []));
  if (counts.prose) parts.push('reglas y voz, como texto');
  const listed = parts.join(', ') || 'Nada que leer';
  return listed.charAt(0).toUpperCase() + listed.slice(1);
}

export const totalOf = (files: readonly FileReading[]): Counts =>
  files.reduce<Counts>(
    (sum, file) => ({
      colors: sum.colors + file.colors,
      typography: sum.typography + file.typography,
      spacing: sum.spacing + file.spacing,
      radius: sum.radius + file.radius,
      shadow: sum.shadow + file.shadow,
      prose: sum.prose || file.prose,
    }),
    { colors: 0, typography: 0, spacing: 0, radius: 0, shadow: 0, prose: false },
  );

const GROUPS = ['typography', 'spacing', 'radius', 'shadow'] as const;
const PARTS = [
  ['name', 'el nombre'],
  ['category', 'la categoría'],
  ['rules', 'las reglas'],
  ['voice', 'la voz'],
  ['imageRules', 'las reglas de imágenes'],
] as const;

/** Every value a proposal sets, so what is confirmed can be read. */
export function changedValues(changes: DesignSystemChanges = {}): { label: string; value: string }[] {
  const colors = (['light', 'dark'] as const).flatMap((theme) =>
    Object.entries(changes.color?.[theme] ?? {}).map(([token, value]) => ({ label: `${tokenLabel(token)} (${theme === 'light' ? 'claro' : 'oscuro'})`, value })),
  );
  const tokens = GROUPS.flatMap((group) => Object.entries(changes[group] ?? {}).map(([token, value]) => ({ label: tokenLabel(token), value })));
  const parts = PARTS.flatMap(([key, label]) => (changes[key] === undefined ? [] : [{ label: label.replace(/^(el|la|las) /, ''), value: changes[key] }]));
  return [...colors, ...tokens, ...parts];
}

export function changedNames(changes: DesignSystemChanges = {}): string[] {
  const tokens = [...Object.keys(changes.color?.light ?? {}), ...Object.keys(changes.color?.dark ?? {}), ...GROUPS.flatMap((group) => Object.keys(changes[group] ?? {}))];
  const parts = PARTS.flatMap(([key, label]) => (changes[key] === undefined ? [] : [label]));
  return [...new Set(tokens.map(tokenLabel)), ...parts];
}
