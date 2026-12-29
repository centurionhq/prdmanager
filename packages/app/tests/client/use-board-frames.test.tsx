/**
 * WO-1133 (SDD-160): the board asks for the files of each design and for the address of each live screen, few
 * at a time, and again only for what changed.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesignFile, DesignProject } from '@prdm/contracts';
import * as design from '../../src/api/design.js';
import { useBoardFrames } from '../../src/routes/construir/use-board-frames.js';

const AT = '2026-12-28T10:00:00Z';
const project = (id: string, revision: number): DesignProject => ({ id, title: `Diseño ${id}`, kind: 'dashboard', documentId: null, docId: null, sectionAnchor: null, revision, createdAt: AT, updatedAt: AT });

function server(initial: Record<string, Record<string, number>>) {
  const files = structuredClone(initial);
  let asked = 0;
  const detail = vi.spyOn(design, 'getDesign').mockImplementation(async (_o, _p, id) => ({
    design: project(id, 1),
    files: Object.entries(files[id]!).map(([path, version]): DesignFile => ({ path, version, bytes: 10 })),
  }));
  const preview = vi.spyOn(design, 'requestDesignPreview').mockImplementation(async (_o, _p, id, { path }) => ({ url: `https://preview.example.test/${id}/${path}?n=${(asked += 1)}` }));
  // Several screens of a design travel in one request: answered, and counted, as each of them.
  const batch = vi.spyOn(design, 'requestDesignPreviews').mockImplementation(async (o, p, id, { paths: screens, revision }) =>
    Promise.all(screens.map(async (path) => ({ path, url: (await design.requestDesignPreview(o, p, id, revision === undefined ? { path } : { path, revision })).url }))),
  );
  const paths = () => preview.mock.calls.map(([, , id, input]) => `${id}:${input.path}`);
  return { files, detail, preview, batch, paths };
}

const screensOf = (result: { current: ReturnType<typeof useBoardFrames> }, id: string) => result.current.designs.find((entry) => entry.id === id)!.screens;
const srcs = (result: { current: ReturnType<typeof useBoardFrames> }, id = 'a') => Object.fromEntries(screensOf(result, id).map((screen) => [screen.path, screen.src]));

function start(designs: DesignProject[], live: string[]) {
  return renderHook((props: { designs: DesignProject[]; live: string[] }) => useBoardFrames('acme', 'web', props.designs, props.live), { initialProps: { designs, live } });
}

afterEach(() => vi.restoreAllMocks());

describe('useBoardFrames', () => {
  const THREE = { a: { 'index.html': 1, 'b.html': 1, 'c.html': 1, 'base.css': 1 } };
  const LIVE = ['a:index.html', 'a:b.html'];

  it('lists the screens of each design and asks an address for the live ones only', async () => {
    const api = server(THREE);
    const { result } = start([project('a', 1)], LIVE);
    await waitFor(() => expect(srcs(result)['b.html']).toBeTruthy());
    expect(screensOf(result, 'a').map((screen) => screen.path)).toEqual(['index.html', 'b.html', 'c.html']);
    expect(srcs(result)['c.html']).toBeNull();
    expect(api.paths()).toEqual(['a:index.html', 'a:b.html']);
  });

  it('asks again only for the screen whose file changed', async () => {
    const api = server(THREE);
    const view = start([project('a', 1)], LIVE);
    await waitFor(() => expect(srcs(view.result)['b.html']).toBeTruthy());
    const before = srcs(view.result);

    api.files.a!['b.html'] = 2;
    view.rerender({ designs: [project('a', 2)], live: LIVE });
    await waitFor(() => expect(srcs(view.result)['b.html']).not.toBe(before['b.html']));
    expect(srcs(view.result)['index.html']).toBe(before['index.html']);
    expect(api.paths()).toEqual(['a:index.html', 'a:b.html', 'a:b.html']);
  });

  it('asks again for every live screen of a design when a stylesheet changes, and leaves the others', async () => {
    const api = server({ ...THREE, z: { 'index.html': 1 } });
    const live = [...LIVE, 'z:index.html'];
    const view = start([project('a', 1), project('z', 1)], live);
    await waitFor(() => expect(srcs(view.result, 'z')['index.html']).toBeTruthy());
    api.preview.mockClear();

    api.files.a!['base.css'] = 2;
    view.rerender({ designs: [project('a', 2), project('z', 1)], live });
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
    expect(api.paths()).toEqual(['a:index.html', 'a:b.html']);
    expect(api.detail).toHaveBeenCalledTimes(3);
  });

  it('drops the address of a screen that stops being live, and asks a new one when it comes back', async () => {
    const api = server(THREE);
    const view = start([project('a', 1)], LIVE);
    await waitFor(() => expect(srcs(view.result)['b.html']).toBeTruthy());

    view.rerender({ designs: [project('a', 1)], live: ['a:index.html'] });
    await waitFor(() => expect(srcs(view.result)['b.html']).toBeNull());
    view.rerender({ designs: [project('a', 1)], live: LIVE });
    await waitFor(() => expect(srcs(view.result)['b.html']).toBeTruthy());
    expect(api.paths()).toEqual(['a:index.html', 'a:b.html', 'a:b.html']);
  });

  it('keeps one address of a screen that left and came back while it was being asked for', async () => {
    const api = server(THREE);
    const waiting: (() => void)[] = [];
    let asked = 0;
    api.preview.mockImplementation(() => new Promise((resolve) => { const n = (asked += 1); waiting.push(() => resolve({ url: `https://preview.example.test/${n}` })); }));
    const view = start([project('a', 1)], ['a:index.html']);
    await waitFor(() => expect(waiting).toHaveLength(1));
    view.rerender({ designs: [project('a', 1)], live: [] });
    view.rerender({ designs: [project('a', 1)], live: ['a:index.html'] });
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[1]!());
    await act(async () => waiting[0]!());
    expect(srcs(view.result)['index.html']).toBe('https://preview.example.test/2');
  });

  it('asks the addresses of the screens of a design in one request, 50 at most in each', async () => {
    const api = server({ a: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`p${i}.html`, 1])), z: { 'index.html': 1 } });
    const { result } = start([project('a', 1), project('z', 1)], [...Array.from({ length: 60 }, (_, i) => `a:p${i}.html`), 'z:index.html']);
    await waitFor(() => expect(Object.values(srcs(result)).every(Boolean)).toBe(true));
    await waitFor(() => expect(srcs(result, 'z')['index.html']).toBeTruthy());
    expect(api.batch.mock.calls.map(([, , id, input]) => [id, input.paths.length])).toEqual([['a', 50], ['a', 10]]);
  });

  it('asks few addresses at once', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `d${i}`);
    const api = server(Object.fromEntries(ids.map((id) => [id, { 'index.html': 1 }])));
    const waiting: (() => void)[] = [];
    api.preview.mockImplementation((_o, _p, id) => new Promise((resolve) => waiting.push(() => resolve({ url: `https://preview.example.test/${id}` }))));
    const { result } = start(ids.map((id) => project(id, 1)), ids.map((id) => `${id}:index.html`));
    await waitFor(() => expect(waiting).toHaveLength(4));
    await act(async () => waiting.splice(0).forEach((answer) => answer()));
    await waitFor(() => expect(waiting).toHaveLength(4));
    await act(async () => waiting.splice(0).forEach((answer) => answer()));
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting.splice(0).forEach((answer) => answer()));
    await waitFor(() => expect(ids.every((id) => srcs(result, id)['index.html'])).toBe(true));
  });

  it('says why a screen could not be loaded, and tries again when asked', async () => {
    const api = server(THREE);
    api.preview.mockRejectedValueOnce(new Error('sin red'));
    const { result } = start([project('a', 1)], ['a:index.html']);
    await waitFor(() => expect(screensOf(result, 'a')[0]!.error).not.toBeNull());
    act(() => result.current.retry('a:index.html'));
    await waitFor(() => expect(srcs(result)['index.html']).toBeTruthy());
    expect(screensOf(result, 'a')[0]!.error).toBeNull();
  });

  it('says why the screens of a design could not be listed, and lists them on reload', async () => {
    const api = server(THREE);
    api.detail.mockRejectedValueOnce(new Error('sin red'));
    const { result } = start([project('a', 1)], []);
    await waitFor(() => expect(result.current.error).not.toBeNull());
    act(() => result.current.reload());
    await waitFor(() => expect(screensOf(result, 'a')).toHaveLength(3));
    expect(result.current.error).toBeNull();
  });
});
