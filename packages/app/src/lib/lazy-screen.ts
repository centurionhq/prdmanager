/**
 * SDD-173 (WO-1248): screens that load on demand. A deploy renames the chunks, so a tab opened before it asks for a
 * file that is gone: the page reloads once to pick up the new names. A chunk that still fails after that is a real
 * error and reaches the route's error screen.
 */
const reloadedKey = (name: string): string => `prdm:chunk-reload:${name}`;

export async function importOrReload<T>(name: string, load: () => Promise<T>, reload: () => void = () => window.location.reload()): Promise<T> {
  try {
    const module = await load();
    sessionStorage.removeItem(reloadedKey(name));
    return module;
  } catch (error) {
    if (sessionStorage.getItem(reloadedKey(name)) !== null) throw error;
    sessionStorage.setItem(reloadedKey(name), '1');
    reload();
    // Never settles: the page is going away, and nothing should flash in the meantime.
    return new Promise<never>(() => {});
  }
}
