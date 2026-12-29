/**
 * `open_sketch` (SDD-156; WO-1107): the person wants to draw what they mean. The drawing surface has no
 * button of its own: it opens on the canvas when the conversation asks for it. Nothing is read or written.
 */
import { z } from 'zod';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

export const openSketchTool: AgentTool = {
  name: 'open_sketch',
  ...READ_ONLY_DECLARATION,
  description:
    'Opens a freehand drawing surface on the person\'s canvas. Use it when they want to draw or sketch what they mean. The drawing is attached to their next message as a file: you cannot see it, so ask them to describe it there.',
  inputSchema: z.strictObject({}),
  async execute(ctx) {
    ctx.emit?.({ type: 'design_sketch' });
    return { opened: true };
  },
};
