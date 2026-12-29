/**
 * Handing designs to whoever builds, as the person sees it (SDD-168; WO-1210, 1211, 1212; canvas
 * `Construir-Entrega*.dc.html`): the state of each design on the board, the cards of the chat and the comparison
 * with what was approved.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstruirCard, ConstruirEvent, DesignProject } from '@prdm/contracts';
import { clearQueryCache } from '../../src/api/query-cache.js';
import * as construir from '../../src/api/construir.js';
import * as design from '../../src/api/design.js';
import { frame, message, PANEL, renderConstruir } from './construir-design-helpers.js';

beforeEach(() => clearQueryCache());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const APPROVAL = { revision: 2, approvedAt: '2026-12-29T12:00:00Z', approvedByName: 'Ana Ríos', documentVersion: 1, designSystem: 'Centurion' };
const BASE: DesignProject = { ...PANEL, documentId: 'x', docId: 'PRD-052', sectionAnchor: 'alcance', revision: 2, approval: null };
const ID = '3f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11';
const CANDIDATE = { designId: ID, title: 'Panel de atrasos', revision: 3, generating: false, screens: 2, sectionAnchor: 'alcance', designSystem: 'Centurion' };

/** The chat leaves `events` when the person writes; what they answer is recorded. */
async function asked(events: ConstruirEvent[], designs: DesignProject[] = [BASE]) {
  const api = renderConstruir({ designs });
  api.send.mockImplementationOnce(async (_o, _p, _c, _i, onEvent) => {
    events.forEach(onEvent);
    onEvent({ type: 'done', finishReason: 'awaiting_user' });
  });
  const answer = vi.spyOn(construir, 'answerConstruirCard').mockImplementation(async (_o, _p, _c, _i, onEvent) => {
    onEvent({ type: 'done', finishReason: 'stop' });
    return 'streamed';
  });
  await frame();
  await userEvent.type(message(), 'dale{Enter}');
  return { ...api, answer };
}
const card = (name: string) => screen.findByRole('form', { name });
const given = (answer: Awaited<ReturnType<typeof asked>>['answer']) => answer.mock.calls[0]![3];
const show = (value: ConstruirCard): ConstruirEvent[] => [{ type: 'card', card: value }];

describe('the state of a design on the board (WO-1210)', () => {
  it.each<[string, Partial<DesignProject>, string[], string]>([
    ['off any document', { documentId: null, docId: null, sectionAnchor: null }, ['Sin documento'], 'No ilustra ningún documento · versión actual 2'],
    ['never approved', {}, ['Sin versión aprobada'], 'PRD-052 · sección Alcance · versión actual 2'],
    ['approved as it is', { approval: APPROVAL }, ['Aprobado: versión 2'], 'PRD-052 · Alcance · aprobada el 29 dic por Ana Ríos'],
    ['changed since', { revision: 5, approval: APPROVAL }, ['Aprobado: versión 2', 'Hay cambios sin aprobar'], 'Aprobada 2 · actual 5 · quien construye lee la 2'],
  ])('one %s says so in words', async (_name, over, badges, caption) => {
    renderConstruir({ designs: [{ ...BASE, ...over }] });
    await frame();
    for (const badge of badges) expect(await screen.findByText(badge)).toBeTruthy();
    expect(screen.getByText(caption)).toBeTruthy();
  });

  it('a design of a document that approves nothing shows no state', async () => {
    renderConstruir({ designs: [{ ...BASE, docId: 'SDD-010' }] });
    await frame();
    expect(screen.queryByText('Sin versión aprobada')).toBeNull();
  });
});

describe('associating and taking off (WO-1210)', () => {
  const link: ConstruirCard = { id: 'c1', kind: 'confirm', action: 'link_design', title: 'Panel de atrasos', designId: ID, docId: 'PRD-052', sectionAnchor: 'alcance' };

  it.each([
    ['Asociar', { confirmed: true }],
    ['Elegir otra sección', { confirmed: false, otherSection: true }],
    ['Ahora no', { confirmed: false }],
  ])('«%s» answers the card by keyboard', async (name, expected) => {
    const { answer } = await asked(show(link));
    const form = await card('¿Asocio «Panel de atrasos» a PRD-052?');
    expect(form.textContent).toContain('Va a ilustrar la sección Alcance. Al publicar se fija la versión que tenga en ese momento.');
    within(form).getByRole('button', { name }).focus();
    await userEvent.keyboard('{Enter}');
    expect(given(answer)).toEqual({ cardId: 'c1', kind: 'confirm', ...expected });
  });

  it('once associated, it can be undone from the chat', async () => {
    const put = vi.spyOn(design, 'linkDesignDocument').mockResolvedValue();
    const api = await asked(show({ ...link, designId: 'd1' }), [{ ...BASE, documentId: null, docId: null, sectionAnchor: null }]);
    api.designs.mockResolvedValue([BASE]);
    await userEvent.click(within(await card('¿Asocio «Panel de atrasos» a PRD-052?')).getByRole('button', { name: 'Asociar' }));
    expect(await screen.findByText('Asocié «Panel de atrasos» a PRD-052, sección Alcance')).toBeTruthy();
    api.designs.mockResolvedValue([{ ...BASE, documentId: null, docId: null }]);
    await userEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(put).toHaveBeenCalledWith('acme', 'web', 'd1', { docId: null, sectionAnchor: null });
    await waitFor(() => expect(screen.queryByText(/^Asocié «/)).toBeNull());
  });

  it('taking it off says what stays recorded', async () => {
    const { answer } = await asked(show({ id: 'c2', kind: 'confirm', action: 'unlink_design', title: 'Aviso', designId: ID, docId: 'PRD-052', approved: { revision: 2, approvedAt: APPROVAL.approvedAt } }));
    const form = await card('¿Desasocio «Aviso» de PRD-052?');
    expect(form.textContent).toContain('El diseño no se borra. Quien construya deja de verlo en sus órdenes.');
    expect(form.textContent).toContain('La versión 2, aprobada el 29 dic, queda registrada.');
    await userEvent.click(within(form).getByRole('button', { name: 'Desasociar' }));
    expect(given(answer)).toEqual({ cardId: 'c2', kind: 'confirm', confirmed: true });
  });
});

describe('the card that publishes (WO-1211)', () => {
  const publish = (over: Partial<typeof CANDIDATE> = {}): ConstruirCard => ({ id: 'c3', kind: 'confirm', action: 'publish_document', systemStamp: 'stamp', title: 'PRD-052', docId: 'PRD-052', versionId: 'v', contentHash: 'h', designs: [{ ...CANDIDATE, ...over }], skipped: ['Exploración de colores'] });

  it('lists what will be fixed and publishes on the click', async () => {
    const { answer } = await asked(show(publish()));
    const form = await card('¿Publico PRD-052 con estos diseños?');
    for (const text of ['Panel de atrasos · versión 3', '2 pantallas · sección Alcance · design system Centurion', '«Exploración de colores» todavía no tiene pantallas y no se fija.']) expect(form.textContent).toContain(text);
    await userEvent.click(within(form).getByRole('button', { name: 'Publicar y fijar' }));
    expect(given(answer)).toEqual({ cardId: 'c3', kind: 'confirm', confirmed: true });
  });

  it.each([
    ['Publicar con la versión 3', true],
    ['Esperar a la 4', false],
  ])('with a generation running offers «%s»', async (name, confirmed) => {
    const { answer } = await asked(show(publish({ generating: true })));
    const form = await card('¿Publico PRD-052 con estos diseños?');
    expect(form.textContent).toContain('Se está generando la 4: se fija la 3, la última terminada');
    await userEvent.click(within(form).getByRole('button', { name }));
    expect(given(answer)).toEqual({ cardId: 'c3', kind: 'confirm', confirmed });
  });
});

describe('approving again (WO-1212)', () => {
  it('says what changes and only the click approves', async () => {
    const { answer } = await asked(show({ id: 'c4', kind: 'confirm', action: 'approve_designs', systemStamp: 'stamp', title: 'PRD-052', docId: 'PRD-052', designs: [{ ...CANDIDATE, revision: 5, replaces: 3, changes: { modified: 1, added: 1, removed: 1 } }] }));
    const form = await card('¿Apruebo la versión 5 para PRD-052?');
    for (const text of ['Queda fijada la versión 5', '1 pantalla modificada, 1 agregada, 1 quitada · reemplaza a la 3', 'La aprobación es tuya, el agente no aprueba. Queda en la auditoría.']) expect(form.textContent).toContain(text);
    await userEvent.click(within(form).getByRole('button', { name: 'Aprobar esta versión' }));
    expect(given(answer)).toEqual({ cardId: 'c4', kind: 'confirm', confirmed: true });
  });

  it('for what was published before approvals existed, lists the current versions', async () => {
    await asked(show({ id: 'c5', kind: 'confirm', action: 'approve_designs', systemStamp: 'stamp', title: 'PRD-052', docId: 'PRD-052', designs: [CANDIDATE] }));
    const form = await card('¿Apruebo las versiones actuales?');
    expect(within(form).getByRole('button', { name: 'Aprobar estas versiones' })).toBeTruthy();
    expect(within(form).getByRole('button', { name: 'Ahora no' })).toBeTruthy();
  });

  it('without permission there is no button', async () => {
    await asked(show({ id: 'c6', kind: 'confirm', action: 'approval_denied', title: 'PRD-052', approved: 3 }));
    const region = await screen.findByRole('region', { name: 'No podés aprobar esta versión' });
    expect(region.textContent).toContain('Aprobar pide permiso de publicación. Pedíselo a un admin del proyecto. Quien construye sigue viendo la versión 3.');
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('lays the approved version beside the current one until the person leaves', async () => {
    const api = await asked([{ type: 'design_approval_compare', designId: 'd1', approved: 1, current: 2, screens: [{ path: 'panel.html', change: 'modified' }, { path: 'filtros.html', change: 'added' }], tokensChanged: false, designSystem: 'Centurion' }], [{ ...BASE, approval: { ...APPROVAL, revision: 1 } }]);
    expect(await screen.findByText('Panel de atrasos · aprobada 1 y actual 2')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Qué cambió' });
    expect(list.textContent).toContain('panel.html · modificada');
    expect(list.textContent).toContain('filtros.html · agregada');
    expect(list.textContent).toContain('Design system · sin cambios de tokens');
    expect(await screen.findByText('No existía en la versión 1')).toBeTruthy();
    await waitFor(() => expect(api.preview).toHaveBeenCalledWith('acme', 'web', 'd1', { path: 'panel.html', revision: 1, approved: true }));
    expect(api.preview).toHaveBeenCalledWith('acme', 'web', 'd1', { path: 'panel.html', revision: 2 });
    await userEvent.click(screen.getByRole('button', { name: 'Salir de comparar' }));
    expect(screen.queryByRole('list', { name: 'Qué cambió' })).toBeNull();
  });

  it('shows the approved version read only, with the way back', async () => {
    const api = await asked([{ type: 'design_version', designId: 'd1', path: 'panel.html', revision: 1, compare: false, approved: true }], [{ ...BASE, approval: { ...APPROVAL, revision: 1 } }]);
    expect(await screen.findByText('Estás viendo la versión aprobada (1). Sólo lectura.')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Estás viendo la versión 1' })).toBeNull();
    expect(await screen.findByText('PRD-052 v1 · Centurion, con los colores de ese día')).toBeTruthy();
    await waitFor(() => expect(api.preview).toHaveBeenCalledWith('acme', 'web', 'd1', expect.objectContaining({ revision: 1, approved: true })));
    await userEvent.click(screen.getByRole('button', { name: 'Volver a la actual' }));
    expect(screen.queryByText(/Sólo lectura/)).toBeNull();
  });
});
