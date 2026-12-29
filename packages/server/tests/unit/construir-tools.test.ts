import { describe, expect, it } from 'vitest';
import { CONSTRUIR_TOOL_NAMES } from '@prdm/contracts';
import { construirTools } from '../../src/agent/construir/turn.js';

describe('construirTools (SDD-152)', () => {
  it('offers exactly the tools the contract names, which is what the app has words for', () => {
    // Building the list never touches the collaboration server `edit_draft` will write through.
    const offered = construirTools({} as never, {} as never, {} as never).map((tool) => tool.name);

    expect([...offered].sort()).toEqual([...CONSTRUIR_TOOL_NAMES].sort());
  });
});
