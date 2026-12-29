import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesignProject, ExportJob } from '@prdm/contracts';
import * as api from '../../src/api/export.js';
import { useExports } from '../../src/routes/construir/export/use-exports.js';

const DESIGNS = [{ id: 'd1', title: 'Panel' }] as unknown as DesignProject[];
const job = (id: string): ExportJob => ({ id, designId: 'd1', format: 'html', status: 'succeeded', fileName: `${id}.html`, createdAt: '2026-01-01T00:00:00Z', notes: [] }) as unknown as ExportJob;

describe('useExports', () => {
  it('announces a job that finished before it was ever seen running, but not one that was already there', async () => {
    const list = vi.spyOn(api, 'listExports').mockResolvedValue({ exports: [job('old')] } as never);
    const { result, rerender } = renderHook(({ revision }) => useExports('o', 'p', DESIGNS, revision), { initialProps: { revision: 0 } });
    await waitFor(() => expect(result.current.byDesign.d1).toBeDefined());
    expect(result.current.finished).toEqual([]);

    list.mockResolvedValue({ exports: [job('old'), { ...job('new'), createdAt: '2026-01-02T00:00:00Z' }] } as never);
    rerender({ revision: 1 });
    await waitFor(() => expect(result.current.finished.map(({ job: done }) => done.id)).toEqual(['new']));
  });
});
