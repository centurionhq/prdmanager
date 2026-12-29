/**
 * `ask_user` (SDD-140, ADR-012 D5): leaves a card of questions for the person and ends the turn. Their
 * answer arrives as the next message.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CONSTRUIR_MAX_QUESTIONS, construirCardSchema, construirQuestionSchema } from '@prdm/contracts';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

const inputSchema = z.object({ questions: z.array(construirQuestionSchema).min(1).max(CONSTRUIR_MAX_QUESTIONS) });

export const askUserTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'ask_user',
  writes: false,
  permission: 'use_agent',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description:
    'Asks the person up to 5 questions as a card with buttons, then ends your turn; the answers arrive as their next message. In a question with options, set recommendedOptionId to the id of the one you recommend (the card marks it: never write that in the text); a question without options is free text. Only ask what changes the result, never what was already answered.',
  inputSchema,
  async execute(ctx: AgentToolContext, input) {
    const card = construirCardSchema.safeParse({ id: randomUUID(), kind: 'questions', questions: input.questions });
    if (!card.success) throw new AgentToolError('invalid_card', card.error.issues.map((issue) => issue.message).join('; '));
    await openCard(ctx, card.data);
    return { asked: input.questions.length, status: 'waiting for the person to answer' };
  },
};
