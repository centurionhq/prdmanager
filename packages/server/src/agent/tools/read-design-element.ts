/**
 * `read_design_element` (SDD-161, WO-1147): the HTML of the element of the turn, what holds it and the CSS that
 * reaches it, bounded. It names no element: it is the one the person selected. Like every tool result it
 * reaches the model fenced as data.
 */
import { randomUUID } from 'node:crypto';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { createTenantDb, type DesignFileRecord } from '@prdm/db';
import { z } from 'zod';
import { cssReaching, type CssSubjects } from '../../design/element-css.js';
import { ELEMENT_ID_ATTRIBUTE } from '../../design/element-ids.js';
import { resolveDesignReference } from '../../design/sanitize.js';
import { locateElement, SourcePatchError } from '../../design/source-patches.js';
import { announceElementWork } from '../construir/design-events.js';
import type { TurnElement } from '../construir/element-target.js';
import { AgentToolError, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

type Element = DefaultTreeAdapterTypes.Element;

const HTML_MAX = 12_000;
const CSS_MAX = 6_000;
/** Stylesheets looked at, and how much of them in all: each is up to 1 MB of the design's. */
const SHEETS_MAX = 20;
const SHEETS_MAX_LENGTH = 2 * 1024 * 1024;
const ANCESTORS_MAX = 20;
const ATTRIBUTE_MAX = 200;

const attribute = (element: Element, name: string): string | undefined => element.attrs.find((candidate) => candidate.name === name)?.value;

/** The element of the turn and the file it is in, as they are now. */
export async function turnElementFile(ctx: AgentToolContext): Promise<{ element: TurnElement; file: DesignFileRecord }> {
  const element = ctx.element;
  if (!element) throw new AgentToolError('no_element', 'no element is selected in this turn');
  const designs = createTenantDb(ctx.pool).forOrg(ctx.orgId).designs;
  const design = await designs.findById(element.designId);
  if (!design || design.projectId !== ctx.project.id) throw new AgentToolError('no_design', 'the design of this turn no longer exists');
  const file = await designs.readFile(design.id, element.path);
  if (!file) throw new AgentToolError('file_not_found', `no file at ${element.path}`);
  return { element, file };
}

function descendants(element: Element): Element[] {
  return element.childNodes.flatMap((child) => ('tagName' in child ? [child, ...descendants(child)] : []));
}

function ancestorsOf(element: Element): Element[] {
  const found: Element[] = [];
  for (let node = element.parentNode as Element | undefined; node && 'tagName' in node; node = node.parentNode as Element | undefined) found.push(node);
  return found;
}

const textOf = (element: Element): string => element.childNodes.map((child) => ('value' in child ? child.value : '')).join('');

function subjectsOf(elements: readonly Element[]): CssSubjects {
  return {
    tags: new Set(elements.map((element) => element.tagName)),
    classes: new Set(elements.flatMap((element) => (attribute(element, 'class') ?? '').split(/\s+/).filter(Boolean))),
    ids: new Set(elements.flatMap((element) => attribute(element, 'id') ?? [])),
  };
}

/** The screen's own `<style>`s and the stylesheets of the design it links to, in the order they apply. */
async function stylesheetsOf(ctx: AgentToolContext, element: TurnElement, root: Element): Promise<string[]> {
  const designs = createTenantDb(ctx.pool).forOrg(ctx.orgId).designs;
  const sheets: string[] = [];
  const linked = new Set<string>();
  let length = 0;
  const add = (sheet: string) => {
    length += sheet.length;
    if (sheets.length < SHEETS_MAX && length <= SHEETS_MAX_LENGTH) sheets.push(sheet);
  };
  for (const node of [root, ...descendants(root)]) {
    if (node.tagName === 'style') add(textOf(node));
    if (node.tagName !== 'link' || attribute(node, 'rel')?.trim().toLowerCase() !== 'stylesheet') continue;
    const target = resolveDesignReference(element.path, attribute(node, 'href') ?? '');
    if (!target?.endsWith('.css') || linked.has(target) || linked.size >= SHEETS_MAX) continue;
    linked.add(target);
    const file = await designs.readFile(element.designId, target);
    if (file) add(file.content);
  }
  return sheets;
}

function describe(node: Element) {
  const [elementId, className, style] = [ELEMENT_ID_ATTRIBUTE, 'class', 'style'].map((name) => attribute(node, name)?.slice(0, ATTRIBUTE_MAX));
  return { tag: node.tagName, elementId, class: className, style };
}

function located(source: string, id: string) {
  try {
    return locateElement(source, id);
  } catch (error: unknown) {
    if (error instanceof SourcePatchError) throw new AgentToolError(error.code, error.message);
    throw error;
  }
}

/** Unsaid means to change it: that is what an element is usually read for. */
const inputSchema = z.strictObject({ toChange: z.boolean().optional() });

export const readDesignElementTool: AgentTool = {
  name: 'read_design_element',
  description: 'Reads the element the person selected: its HTML, the elements that hold it and the CSS rules that reach it. Read it before changing it. Pass toChange false when you only read it to answer a question.',
  inputSchema,
  writes: false,
  permission: 'view',
  /** The bounds below, with room for what escaping adds. */
  maxOutputBytes: 64 * 1024,
  terminal: false,
  async execute(ctx, input) {
    const { element, file } = await turnElementFile(ctx);
    const { node, html } = located(file.content, element.elementId);
    const ancestors = ancestorsOf(node);
    const root = ancestors.at(-1) ?? node;
    const css = cssReaching(await stylesheetsOf(ctx, element, root), subjectsOf([node, ...ancestors, ...descendants(node)]));
    if ((input as z.output<typeof inputSchema>).toChange !== false) announceElementWork(ctx);
    const truncated = [...(html.length > HTML_MAX ? ['html'] : []), ...(css.length > CSS_MAX ? ['css'] : [])];
    // Only what was read can be changed. The model learns the id from this result, so it cannot write before seeing it.
    element.read = { id: randomUUID(), version: file.version, truncated: html.length > HTML_MAX };
    return {
      readId: element.read.id,
      path: element.path,
      version: file.version,
      elementId: element.elementId,
      html: html.slice(0, HTML_MAX),
      ancestors: ancestors.filter((ancestor) => ancestor.tagName !== 'html').slice(0, ANCESTORS_MAX).map(describe),
      css: css.slice(0, CSS_MAX),
      ...(truncated.length > 0 ? { truncated } : {}),
    };
  },
};
