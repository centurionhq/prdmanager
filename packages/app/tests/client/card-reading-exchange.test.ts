import { describe, expect, it } from 'vitest';
import type { ConstruirMessage } from '@prdm/contracts';
import { readableMessages } from '../../src/routes/construir/card-reading.js';

const message = (over: object) => ({ id: 'm', content: '', ...over }) as unknown as ConstruirMessage;

describe('an import read back after a reload', () => {
  it('words both clicks without raw ids', () => {
    const read = readableMessages([
      message({ role: 'assistant', toolCalls: [{ id: 'c1', name: 'propose_import', argumentsJson: JSON.stringify({ source: 'url', url: 'https://site.test/panel' }) }] }),
      message({ role: 'tool', toolName: 'propose_import', toolCallId: 'c1', toolOk: true, content: '{}' }),
      message({ role: 'user', content: 'Confirmé: traje la vista previa. Todavía no se creó nada.' }),
      message({ role: 'user', content: 'Confirmé: se creó el diseño 0f8fad5b-d9cb-469f-a165-70867728950e.' }),
    ]);
    expect(read[2]!.content).toBe('Confirmé: traje la vista previa «https://site.test/panel».');
    expect(read[3]!.content).toBe('Confirmé: se creó el diseño.');
  });
});
