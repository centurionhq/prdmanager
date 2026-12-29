/** What the server says when it refuses a design system, in the person's words. */
import { ApiClientError } from '../../../api/api-client-error.js';
import { errorMessage } from '../../../api/error-message.js';

const KINDS: Readonly<Record<string, string>> = {
  color: 'de color',
  typography: 'de tipografía',
  spacing: 'de espaciado',
  radius: 'de radio',
  shadow: 'de sombra',
};

const REFUSALS: readonly [RegExp, string][] = [
  [/the archive is too large/, 'El archivo supera el tope de 1 MB.'],
  [/a file that is not part of a design system/, 'Trae un archivo que no está en el formato.'],
  [/a file that is too large/, 'Al descomprimir supera el tope (posible bomba de compresión).'],
  [/the archive has no design-system\.json/, 'Falta design-system.json.'],
  [/not a design system archive/, 'No es un .zip de design system, o su JSON no es válido.'],
  [/nothing in those files is a design system/, 'Ningún archivo trae un design system: mandá variables CSS, un DESIGN.md o un JSON de tokens.'],
  [/is too long/, 'Un archivo de texto es demasiado largo.'],
  [/only an approved design system/, 'Sólo un sistema aprobado puede ser el por defecto.'],
  [/holds at most (\d+) design systems/, 'El proyecto llegó al máximo de design systems.'],
  [/is at version \d+/, 'Hay una versión más nueva. No se pisó nada.'],
  [/design previews are not configured/, 'La vista previa no está configurada en este servidor.'],
];

export function systemError(error: unknown): string {
  if (!(error instanceof ApiClientError)) return errorMessage(error);
  if (error.status === 403) return 'No tenés permiso para hacerlo.';
  const known = REFUSALS.find(([pattern]) => pattern.test(error.message));
  if (known) return known[1];
  const value = /not a (color|typography|spacing|radius|shadow) value/.exec(error.message);
  if (value) return `El servidor rechazó el valor: no es un valor ${KINDS[value[1]!]} admitido (sin url(), punto y coma ni llaves).`;
  const invalid = /invalid (?:design system|request body): (.*)/s.exec(error.message);
  if (invalid) return `El servidor rechazó el contenido: ${invalid[1]}`;
  return errorMessage(error);
}

export const isStale = (error: unknown): boolean => error instanceof ApiClientError && error.status === 409 && /is at version/.test(error.message);
