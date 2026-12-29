/**
 * `show_layers` (SDD-142 F3-04, WO-954): opens the layer tree of a screen on the person's canvas, with an
 * element picked, when they cannot find something. It changes nothing and reaches only the design of the turn.
 * What it reads of the screen is untrusted and goes back to the model as data.
 */
import { designElementIdSchema, designPathSchema } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';
import { DesignTooComplexError, parseDesignHtml } from '../../design/parse.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

export const SHOW_LAYERS_TOOL = 'show_layers';

const LAYERS_MAX = 200;
const TEXT_MAX = 60;
/** The screen itself and the marks inside a text are not layers. */
const NOT_LAYERS = new Set(['html', 'head', 'body', 'br', 'b', 'i', 'u', 'em', 'strong']);

export interface Layer {
  elementId: string;
  tag: string;
  depth: number;
  text: string;
}

type Node = DefaultTreeAdapterTypes.ChildNode;

/** The words of an element, stopping once there are enough. */
function textOf(node: Node, so: string): string {
  if (so.length >= TEXT_MAX) return so;
  if ('value' in node) return `${so}${node.value}`;
  return 'childNodes' in node && node.nodeName !== 'script' && node.nodeName !== 'style' ? node.childNodes.reduce((text, child) => textOf(child, text), so) : so;
}

export function layersOf(html: string): Layer[] {
  const layers: Layer[] = [];
  const walk = (node: Node | DefaultTreeAdapterTypes.Document, depth: number): void => {
    if (layers.length >= LAYERS_MAX || !('childNodes' in node)) return;
    for (const child of node.childNodes) {
      const id = 'attrs' in child && !NOT_LAYERS.has(child.nodeName) ? child.attrs.find((attr) => attr.name === 'data-cn-id')?.value : undefined;
      if (id !== undefined && layers.length < LAYERS_MAX) layers.push({ elementId: id, tag: child.nodeName, depth, text: textOf(child, '').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) });
      walk(child, id === undefined ? depth : depth + 1);
    }
  };
  walk(parseDesignHtml(html), 0);
  return layers;
}

const inputSchema = z.strictObject({ screen: designPathSchema.optional(), elementId: designElementIdSchema.optional() });

export function createShowLayersTool(designId: string, screen = 'index.html'): AgentTool {
  async function read(ctx: AgentToolContext, path: string): Promise<string> {
    const designs = createTenantDb(ctx.pool).forOrg(ctx.orgId).designs;
    const design = await designs.findById(designId);
    const file = design && design.projectId === ctx.project.id ? await designs.readFile(designId, path) : null;
    if (!file) throw new AgentToolError('unknown_screen', 'this design has no such screen');
    return file.content;
  }
  return {
    name: SHOW_LAYERS_TOOL,
    description:
      'Opens the layers of a screen on the person\'s canvas and lists its elements (id, tag, text). Use it when they cannot find an element: call it once to see the ids, then again with elementId to leave that one picked. It changes nothing.',
    inputSchema,
    writes: false,
    permission: 'view',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(ctx, input) {
      const { screen: path = screen, elementId } = input as z.output<typeof inputSchema>;
      let elements: Layer[];
      try {
        elements = layersOf(await read(ctx, path));
      } catch (error: unknown) {
        if (error instanceof DesignTooComplexError) throw new AgentToolError('screen_too_complex', error.message);
        throw error;
      }
      if (elementId !== undefined && !elements.some((element) => element.elementId === elementId)) throw new AgentToolError('unknown_element', 'the screen has no element with that id');
      ctx.emit?.({ type: 'design_layers', designId, path, elementId: elementId ?? null });
      return { screen: path, picked: elementId ?? null, elements };
    },
  };
}
