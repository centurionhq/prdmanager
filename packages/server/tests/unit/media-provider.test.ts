import { describe, expect, test } from 'vitest';
import { createDeepSeekClient } from '../../src/agent/deepseek-client.js';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDisabledMediaProvider, MEDIA_DISABLED_REASON } from '../../src/agent/media-provider.js';

const TEXT_ONLY = { text: true, vision: false, image: false, audio: false, video: false };

describe('LlmClient capabilities (ADR-012 D14)', () => {
  // api-docs.deepseek.com/guides/vision: `deepseek-flash` takes images; the legacy ids are served by it.
  test.each([undefined, 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'])('DeepSeek %s takes text and images', (model) => {
    expect(createDeepSeekClient({ apiKey: 'unused', model }).capabilities).toEqual({ ...TEXT_ONLY, vision: true });
  });

  test('any other DeepSeek model is taken to read text only', () => {
    expect(createDeepSeekClient({ apiKey: 'unused', model: 'deepseek-v4-pro' }).capabilities).toEqual(TEXT_ONLY);
  });

  test('the fake client declares text only unless told otherwise', () => {
    expect(createFakeLlmClient([]).capabilities).toEqual(TEXT_ONLY);
  });
});

describe('disabled MediaProvider (ADR-012 D14, PRD-046 R16.3)', () => {
  test.each(['image', 'audio', 'video'] as const)('answers a %s request with the reason it is disabled', async (kind) => {
    const provider = createDisabledMediaProvider();

    await expect(provider.generate({ kind, prompt: 'a logo' })).resolves.toEqual({ status: 'disabled', reason: MEDIA_DISABLED_REASON });
  });
});
