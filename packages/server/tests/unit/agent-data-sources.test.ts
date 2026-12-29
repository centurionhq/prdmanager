/** WO-1105 (SDD-156): the model is offered the configured sources and nothing that would configure one. */
import { describe, expect, test } from 'vitest';
import { construirTools } from '../../src/agent/construir/turn.js';

describe('data source tools of the agent (WO-1105)', () => {
  const names = (sources?: unknown) => construirTools({} as never, {} as never, undefined, '', sources as never).map((tool) => tool.name);

  test('are offered only with data sources, read-only, and none creates or changes a connector', () => {
    expect(names()).not.toContain('list_data_sources');
    expect(names({})).toContain('list_data_sources');
    expect(names({}).filter((name) => /connector|source|credential/i.test(name))).toEqual(['list_data_sources']);
    const tool = construirTools({} as never, {} as never, undefined, '', {} as never).find((candidate) => candidate.name === 'list_data_sources')!;
    expect(tool).toMatchObject({ writes: false, permission: 'view', terminal: false });
    expect(Object.keys((tool.inputSchema as unknown as { shape: object }).shape)).toEqual(['source']);
  });
});
