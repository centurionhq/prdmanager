const plural = (count: number, one: string) => `hace ${count} ${count === 1 ? one : `${one}s`}`;

/** «hace 3 horas»: how long ago, in the unit a person would say. */
export function ago(iso: string, now: number = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return plural(minutes, 'minuto');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, 'hora');
  return plural(Math.floor(hours / 24), 'día');
}

export const hourOf = (iso: string): string => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
