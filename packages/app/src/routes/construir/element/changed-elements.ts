/**
 * The elements a shared style reaches (SDD-162, canvas state 13): those a rule, or their own style, that uses
 * one of the variables applies to. The screen's CSS is untrusted and large, so it is read in one pass.
 */
import { DESIGN_BRIDGE_RECTS_MAX } from '@prdm/contracts';

/** `selector` and body of every innermost block of a sheet. */
function rules(css: string): [string, string][] {
  return css
    .replace(/\/\*(?:[^*]|\*(?!\/))*\*\//g, '')
    .split('}')
    .flatMap((chunk) => {
      const open = chunk.lastIndexOf('{');
      if (open === -1) return [];
      const before = chunk.slice(0, open);
      return [[before.slice(before.lastIndexOf('{') + 1).trim(), chunk.slice(open + 1)] as [string, string]];
    });
}

const uses = (text: string, names: ReadonlySet<string>): boolean => [...text.matchAll(/var\(\s*(--[\w-]+)/g)].some(([, name]) => names.has(name!));

export function changedElements(html: string, sheets: readonly string[], names: readonly string[]): string[] {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const css = [...sheets, ...[...page.querySelectorAll('style')].map((style) => style.textContent ?? '')];
  const all = css.flatMap(rules);
  const reached = new Set(names);
  // A variable written with one of them changes with it.
  for (const [, body] of all) {
    for (const [, alias, value] of body.matchAll(/(?<![\w-])(--[\w-]+)\s*:([^;]*)/g)) if (uses(value!, reached)) reached.add(alias!);
  }
  const found = new Set<Element>();
  for (const [selector, body] of all) {
    // A declaration of a variable is not an element that shows it.
    if (!uses(body.replace(/(?<![\w-])--[\w-]+\s*:[^;]*/g, ''), reached)) continue;
    try {
      page.body.querySelectorAll(selector).forEach((element) => found.add(element));
    } catch {
      // A selector the parser does not take, such as one of a keyframe.
    }
  }
  page.body.querySelectorAll('[style]').forEach((element) => {
    if (uses(element.getAttribute('style')!, reached)) found.add(element);
  });
  return [...found].flatMap((element) => element.getAttribute('data-cn-id') ?? []).slice(0, DESIGN_BRIDGE_RECTS_MAX);
}
