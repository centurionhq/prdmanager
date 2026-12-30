import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { createRenderService } from '../../src/render/service.js';

vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), execFileSync: vi.fn() }));

describe('browser lookup', () => {
  it('asks again after a lookup that failed, and only until one answers', async () => {
    const lookup = vi.mocked(execFileSync);
    lookup.mockImplementationOnce(() => {
      throw new Error('timeout');
    });
    lookup.mockReturnValue('/ms-playwright/chromium-1/chrome-linux64/chrome\n');
    const run = vi.fn(async () => ({ code: 1, timedOut: false }));
    const service = createRenderService({ enabled: true, exists: () => true, run });

    await service.available();
    expect(run).not.toHaveBeenCalled();
    await service.available();
    await service.available();

    expect(run).toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
