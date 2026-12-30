import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignProject, ExportJob } from '@prdm/contracts';
import * as api from '../../src/api/export.js';
import { useExports } from '../../src/routes/construir/export/use-exports.js';

const DESIGNS = [{ id: 'd1', title: 'Panel' }] as unknown as DesignProject[];
const running = { id: 'j1', designId: 'd1', format: 'html', status: 'running', createdAt: '2026-01-01T00:00:00Z', notes: [] } as unknown as ExportJob;

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function setTab(hidden: boolean): Promise<void> {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  return act(async () => void document.dispatchEvent(new Event('visibilitychange')));
}

describe('polling a running job (WO-1246)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function mount() {
    const list = vi.spyOn(api, 'listExports').mockImplementation(async () => ({ exports: [{ ...running }] }) as never);
    const hook = renderHook(() => useExports('o', 'p', DESIGNS, 0));
    await wait(0);
    return { list, hook };
  }

  it('spaces the reads from 2 s up to 10 s while nothing changes, keeping the same state', async () => {
    const { list, hook } = await mount();
    const first = hook.result.current.byDesign;

    for (const [ms, calls] of [[2000, 2], [2000, 2], [2000, 3], [8000, 4], [9999, 4], [1, 5], [10_000, 6]] as const) {
      await wait(ms);
      expect(list).toHaveBeenCalledTimes(calls);
    }
    expect(hook.result.current.byDesign).toBe(first);
  });

  it('does not read while the tab is hidden, and reads at once when it comes back', async () => {
    const { list } = await mount();

    await setTab(true);
    await wait(60_000);
    expect(list).toHaveBeenCalledTimes(1);

    await setTab(false);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
