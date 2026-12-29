/** WO-956 and canvas state 13: the accent of a design, and which elements a shared style reaches. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../src/api/api-client-error.js';
import * as editApi from '../../src/api/design-edit.js';
import * as designApi from '../../src/api/design.js';
import { changedElements } from '../../src/routes/construir/element/changed-elements.js';
import { spliceRuns } from '../../src/routes/construir/element/element-source.js';
import { Tweaks } from '../../src/routes/construir/Tweaks.js';

vi.mock('../../src/api/design.js', async (original) => ({ ...(await original<object>()), getDesign: vi.fn(), getDesignFile: vi.fn() }));
vi.mock('../../src/api/design-edit.js', () => ({ tweakDesign: vi.fn() }));

const DESIGN = { id: 'd1', title: 'Panel', revision: 3 } as unknown as DesignProject;
const CSS = ':root{--accent:#1f4fa0;--senal:#1e7f4f}';
const tweak = vi.mocked(editApi.tweakDesign);

beforeEach(() => {
  vi.mocked(designApi.getDesign).mockResolvedValue({ design: DESIGN, files: [{ path: 'index.html' }, { path: 'detalle.html' }, { path: 'estilos.css' }] as never });
  vi.mocked(designApi.getDesignFile).mockImplementation(async (_o, _p, _d, path) => ({ path, version: 1, content: path === 'estilos.css' ? CSS : '<p></p>' }));
  tweak.mockResolvedValue({ revision: 4, screens: ['index.html', 'detalle.html'], files: ['estilos.css'] });
});
afterEach(() => vi.resetAllMocks());

function setup(made = false) {
  const props = { onTweaked: vi.fn(), onChanged: vi.fn(), onUndo: vi.fn() };
  render(<Tweaks orgSlug="o" projectSlug="p" design={DESIGN} busy={false} made={made ? { designId: 'd1', revision: 4, screens: ['a', 'b'], variables: ['--accent'] } : null} {...props} />);
  return props;
}

describe('the adjustments of a design', () => {
  it('gives the accent the color picked, against the revision read, for every screen', async () => {
    const { onTweaked } = setup();
    expect(await screen.findByText('Valen para todas las pantallas de este diseño.')).toBeTruthy();
    expect(screen.getByText('Se ve al instante en las 2 pantallas y se guarda en estilos.css.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'senal' }));

    expect(tweak).toHaveBeenCalledWith('o', 'p', 'd1', { expectedRevision: 3, changes: [{ name: '--accent', value: '#1e7f4f' }] });
    await waitFor(() => expect(onTweaked).toHaveBeenCalledWith({ designId: 'd1', revision: 4, screens: ['index.html', 'detalle.html'], variables: ['--accent'] }));
  });

  it('says a change that was refused because the design moved on', async () => {
    tweak.mockRejectedValue(new ApiClientError(409, 'version_conflict', 'moved'));
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'senal' }));
    expect((await screen.findByRole('alert')).textContent).toContain('cambió mientras tanto');
  });

  it('offers to take the change back in all the screens it reached', async () => {
    const { onUndo } = setup(true);
    await userEvent.click(await screen.findByRole('button', { name: 'Deshacer en las 2' }));
    expect(onUndo).toHaveBeenCalled();
  });
});

describe('changedElements', () => {
  const HTML = `<html><head><style>.b{border-color:var(--hover)}</style></head><body><h1 data-cn-id="t">x</h1><p class="b" data-cn-id="p">y</p><span style="color: var(--accent)" data-cn-id="s">z</span><i data-cn-id="i">w</i></body></html>`;

  it('names what a rule or its own style paints with the variable, also through another one', () => {
    const sheet = ':root{--accent:red;--hover:var(--accent)} @media (min-width:1px){h1{color:var(--accent)}} i{color:var(--other)}';
    expect(changedElements(HTML, [sheet], ['--accent']).sort()).toEqual(['p', 's', 't']);
  });

  it('takes any sheet without failing', () => {
    expect(changedElements(HTML, ['@@{{{ x:var(--accent)}', `${'a'.repeat(200_000)}`], ['--nope'])).toEqual([]);
  });
});

describe('hostile input stays bounded (review of WO-950 and WO-956)', () => {
  it('reads CSS with thousands of comments that never close, and splices thousands of stretches, quickly', () => {
    const from = performance.now();
    expect(changedElements('<p data-cn-id="p">x</p>', ['/*a'.repeat(300_000)], ['--accent'])).toEqual([]);
    const runs = Array.from({ length: 20_000 }, (_, i) => ({ text: 'a', bold: i % 2 === 0 }));
    expect(spliceRuns(runs, `${'a'.repeat(20_000)}b`).map((run) => run.text).join('').endsWith('ab')).toBe(true);
    expect(performance.now() - from).toBeLessThan(2000);
  });
});
