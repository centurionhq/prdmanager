/**
 * The elements a shared style reaches (SDD-162, canvas state 13): those a rule, or their own style, that uses
 * one of the variables applies to. The screen's CSS is untrusted and large, so it is read in one pass.
 */
import { DESIGN_BRIDGE_RECTS_MAX } from '@prdm/contracts';
import { attribute, bodyOf, findAllIn, findAllUnder, parseScreen, textOf } from './screen-dom.js';

/** What is read of a design's CSS, and what is searched with it: a hostile one does not get to hold the app. */
const CSS_MAX = 200_000;
const SEARCHES_MAX = 100;
const SELECTOR_MAX = 200;

function withoutComments(css: string): string {
  let kept = '';
  let from = 0;
  for (;;) {
    const open = css.indexOf('/*', from);
    if (open === -1) return kept + css.slice(from);
    kept += css.slice(from, open);
    const close = css.indexOf('*/', open + 2);
    // One that never closes takes the rest with it, as in a browser.
    if (close === -1) return kept;
    from = close + 2;
  }
}

/** `selector` and body of every innermost block of a sheet. */
function rules(css: string): [string, string][] {
  return withoutComments(css.slice(0, CSS_MAX))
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
  const page = parseScreen(html);
  const css = [...sheets, ...findAllIn(page, 'style').map(textOf)];
  const all = css.flatMap(rules);
  const reached = new Set(names);
  // A variable written with one of them changes with it.
  for (const [, body] of all) {
    for (const [, alias, value] of body.matchAll(/(?<![\w-])(--[\w-]{1,100})\s*:([^;]*)/g)) if (uses(value!, reached)) reached.add(alias!);
  }
  const found = new Set<Element>();
  let searches = 0;
  for (const [selector, body] of all) {
    // A declaration of a variable is not an element that shows it.
    if (!uses(body.replace(/(?<![\w-])--[\w-]{1,100}\s*:[^;]*/g, ''), reached)) continue;
    // `:has` searches the whole tree again from every element.
    if (selector.length > SELECTOR_MAX || selector.includes(':has') || searches >= SEARCHES_MAX) continue;
    searches += 1;
    try {
      findAllUnder(bodyOf(page), selector).forEach((element) => found.add(element));
    } catch {
      // A selector the parser does not take, such as one of a keyframe.
    }
  }
  findAllUnder(bodyOf(page), '[style]').forEach((element) => {
    if (uses(attribute(element, 'style')!, reached)) found.add(element);
  });
  return [...found].flatMap((element) => attribute(element, 'data-cn-id') ?? []).slice(0, DESIGN_BRIDGE_RECTS_MAX);
}
