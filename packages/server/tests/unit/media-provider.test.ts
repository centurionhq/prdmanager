import { describe, expect, test } from 'vitest';
import { createDeepSeekClient } from '../../src/agent/deepseek-client.js';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDisabledMediaProvider, MEDIA_DISABLED_REASON } from '../../src/agent/media-provider.js';

const TEXT_ONLY = { text: true, vision: false, image: false, audio: false, video: false };

describe('LlmClient capabilities (ADR-012 D14)', () => {
  test('DeepSeek declares text only', () => {
    expect(createDeepSeekClient({ apiKey: 'unused' }).capabilities).toEqual(TEXT_ONLY);
  });

  test('the fake client declares the same capabilities as the real one', () => {
    expect(createFakeLlmClient([]).capabilities).toEqual(TEXT_ONLY);
  });
});

describe('disabled MediaProvider (ADR-012 D14, PRD-046 R16.3)', () => {
  test.each(['image', 'audio', 'video'] as const)('answers a %s request with the reason it is disabled', async (kind) => {
    const provider = createDisabledMediaProvider();

    await expect(provider.generate({ kind, prompt: 'a logo' })).resolves.toEqual({ status: 'disabled', reason: MEDIA_DISABLED_REASON });
  });
});
