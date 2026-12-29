/**
 * The evidence record a research leaves (ADR-015 H5): a claim is kept only when its quote is really in the
 * source it names; the server reads the source itself, never the model's account of it. The rest stays open.
 */
import { z } from 'zod';
import { READ_ONLY_DECLARATION, type AgentTool } from '../tools/tool.js';

export const RECORD_TOOL_NAME = 'record_evidence';
/** Shorter quotes are found anywhere and support nothing. */
const MIN_QUOTE_LENGTH = 8;

const recordSchema = z.object({
  claim: z.string().min(1).max(500),
  sourceId: z.string().min(1).max(100),
  quote: z.string().min(1).max(1_000),
  confidence: z.enum(['high', 'medium', 'low']),
});
export type EvidenceRecord = z.infer<typeof recordSchema>;

const inputSchema = z.object({
  records: z.array(recordSchema).max(20),
  openQuestions: z.array(z.string().min(1).max(500)).max(10).optional(),
});

export interface EvidenceRegister {
  records: EvidenceRecord[];
  openQuestions: string[];
}

/** The text of a source of this project, or `null` if there is none with that id. */
export type LoadSource = (id: string) => Promise<string | null>;

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

export async function checkEvidence(input: z.infer<typeof inputSchema>, loadSource: LoadSource): Promise<EvidenceRegister> {
  const checked = await Promise.all(
    input.records.map(async (record) => {
      const quote = collapse(record.quote);
      const source = quote.length >= MIN_QUOTE_LENGTH ? await loadSource(record.sourceId) : null;
      return { record, supported: source !== null && collapse(source).includes(quote) };
    }),
  );
  return {
    records: checked.filter((entry) => entry.supported).map((entry) => entry.record),
    openQuestions: [...(input.openQuestions ?? []), ...checked.filter((entry) => !entry.supported).map((entry) => entry.record.claim)],
  };
}

/** The sub-turn's only way to answer. `keep` receives what survived the check. */
export function createRecordEvidenceTool(loadSource: LoadSource, keep: (register: EvidenceRegister) => void): AgentTool<z.infer<typeof inputSchema>> {
  return {
    name: RECORD_TOOL_NAME,
    ...READ_ONLY_DECLARATION,
    terminal: true,
    description:
      'Ends the research. Each record is a claim with the id of its source and a quote copied literally from it; claims whose quote is not in the source are discarded. Put what you found no source for in openQuestions.',
    inputSchema,
    async execute(_ctx, input) {
      const register = await checkEvidence(input, loadSource);
      keep(register);
      return { kept: register.records.length };
    },
  };
}
