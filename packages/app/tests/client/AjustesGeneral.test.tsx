import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectSettingsSchema } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import { AjustesGeneral } from '../../src/routes/AjustesGeneral.js';
import { makeProjectOverview, makeProjectShellContext } from './fixtures.js';

const FOLDERS = {
  MRD: 'docs/mrd',
  PRD: 'docs/prd',
  FR: 'docs/fr',
  SDD: 'docs/sdd',
  ADR: 'docs/adr',
  WO: 'docs/wo',
  ART: 'docs/art',
  FB: 'docs/fb',
};

const FULL_SETTINGS = {
  folders: FOLDERS,
  ignore: ['node_modules/**', 'dist/**'],
  git: { max_commits: 250, enforce_refs: true, enforce_refs_since: 'abc1234' },
  triage: { auto_link_min_score: 0.5, auto_link_margin: 1.05, max_candidates: 5, min_matched_terms: 2 },
  lifecycle: { grandfathered: [{ id: 'PRD-001', hash: 'a'.repeat(64) }] },
  default_branch: 'main',
  github_repository: 'acme/web',
  github_repository_id: 42,
  github_owner_id: 7,
  hash_algo_version: 2,
};

function renderAjustesGeneral(overrides: Record<string, unknown> = {}, context = makeProjectShellContext('admin')) {
  const settings = projectSettingsSchema.parse({ ...FULL_SETTINGS, ...overrides });
  const project = makeProjectOverview({ ...context.project, settings });
  const router = createMemoryRouter(
    [
      {
        path: '/ctx',
        element: <Outlet context={{ ...context, project }} />,
        children: [{ index: true, element: <AjustesGeneral /> }],
      },
    ],
    { initialEntries: ['/ctx'] },
  );
  render(<RouterProvider router={router} />);
}

describe('AjustesGeneral', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the project identity and its current default branch', () => {
    renderAjustesGeneral();

    expect(screen.getByText('Web')).toBeTruthy();
    expect(screen.getByLabelText('Rama por defecto')).toHaveProperty('value', 'main');
  });

  it('is read-only, with no save, without permission to manage the project settings', () => {
    renderAjustesGeneral({}, makeProjectShellContext('member', 'editor'));

    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(screen.getByLabelText('Rama por defecto').closest('fieldset')).toHaveProperty('disabled', true);
    expect(screen.getByText('Solo quienes administran el proyecto pueden cambiar estos datos.')).toBeTruthy();
  });

  it('saves a new default branch', async () => {
    renderAjustesGeneral();
    const update = vi.spyOn(client, 'updateProjectSettings').mockImplementation(async (_orgSlug, _projectSlug, input) => ({
      id: 'proj1',
      slug: 'web',
      name: 'Web',
      graphProjectId: 'prj_abc',
      settings: input.settings,
      archivedAt: null,
    }));

    const input = screen.getByLabelText('Rama por defecto');
    await userEvent.clear(input);
    await userEvent.type(input, 'develop');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith('acme', 'web', { settings: expect.objectContaining({ default_branch: 'develop' }) }),
    );
    expect(await screen.findByText('Guardado.')).toBeTruthy();
  });

  it('surfaces a server error without crashing', async () => {
    renderAjustesGeneral();
    vi.spyOn(client, 'updateProjectSettings').mockRejectedValue(new client.ApiClientError(422, 'validation_error', 'invalid branch'));

    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findByText('Hay datos que no son válidos. Detalle: invalid branch')).toBeTruthy();
  });

  it('shows the editable settings fields with their values', () => {
    renderAjustesGeneral();

    expect(screen.getByLabelText('Rama por defecto')).toHaveProperty('value', 'main');
    const folderLabels = {
      MRD: 'Mercado (MRD)',
      PRD: 'Producto (PRD)',
      FR: 'Feature request (FR)',
      SDD: 'Blueprint (SDD)',
      ADR: 'Decisión (ADR)',
      WO: 'Orden de trabajo (WO)',
      ART: 'Artefacto (ART)',
      FB: 'Feedback (FB)',
    };
    for (const [kind, label] of Object.entries(folderLabels)) {
      expect(screen.getByLabelText(label)).toHaveProperty('value', FOLDERS[kind as keyof typeof FOLDERS]);
    }
    expect(screen.getByLabelText('Patrones ignorados')).toHaveProperty('value', 'node_modules/**\ndist/**');
    expect(screen.getByLabelText('Cuántos commits revisar')).toHaveProperty('value', '250');
    expect(screen.getByLabelText('Desde qué commit exigir el trailer «Refs:»')).toHaveProperty('value', 'abc1234');
    expect(screen.getByLabelText('Puntaje mínimo del candidato')).toHaveProperty('value', '0.5');
    expect(screen.getByLabelText('Ventaja sobre el segundo')).toHaveProperty('value', '1.05');
    expect(screen.getByLabelText('Candidatas a comparar')).toHaveProperty('value', '5');
    expect(screen.getByLabelText('Términos en común')).toHaveProperty('value', '2');
    expect(screen.getByRole('checkbox', { name: /en todo commit/ })).toHaveProperty('checked', true);
  });

  it('sends the complete settings object with only the edited fields changed', async () => {
    renderAjustesGeneral();
    const update = vi.spyOn(client, 'updateProjectSettings').mockImplementation(async (_orgSlug, _projectSlug, input) => ({
      id: 'proj1',
      slug: 'web',
      name: 'Web',
      graphProjectId: 'prj_abc',
      settings: input.settings,
      archivedAt: null,
    }));

    const folder = screen.getByLabelText('Decisión (ADR)');
    await userEvent.clear(folder);
    await userEvent.type(folder, 'docs/decisions');
    const score = screen.getByLabelText('Puntaje mínimo del candidato');
    await userEvent.clear(score);
    await userEvent.type(score, '0.8');
    await userEvent.click(screen.getByRole('checkbox', { name: /en todo commit/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith('acme', 'web', {
      settings: {
        folders: { ...FOLDERS, ADR: 'docs/decisions' },
        ignore: ['node_modules/**', 'dist/**'],
        git: { max_commits: 250, enforce_refs: false, enforce_refs_since: 'abc1234' },
        triage: { auto_link_min_score: 0.8, auto_link_margin: 1.05, max_candidates: 5, min_matched_terms: 2 },
        lifecycle: { grandfathered: [{ id: 'PRD-001', hash: 'a'.repeat(64) }] },
        default_branch: 'main',
        github_repository: 'acme/web',
        github_repository_id: 42,
        github_owner_id: 7,
        hash_algo_version: 2,
      },
    });
  });

  it('does not send an invalid sha and explains why', async () => {
    renderAjustesGeneral();
    const update = vi.spyOn(client, 'updateProjectSettings');

    const since = screen.getByLabelText('Desde qué commit exigir el trailer «Refs:»');
    await userEvent.clear(since);
    await userEvent.type(since, 'zzz');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findByText('Escribí un sha de 7 a 40 caracteres hexadecimales, o dejá el campo vacío.')).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps folders, ignored files and the triage numbers inside «Avanzado», folded', () => {
    renderAjustesGeneral();

    const advanced = screen.getByText('Avanzado').closest('details') as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    for (const label of ['Decisión (ADR)', 'Patrones ignorados', 'Puntaje mínimo del candidato', 'Términos en común']) {
      expect(advanced.contains(screen.getByLabelText(label))).toBe(true);
    }
    for (const label of ['Rama por defecto', 'Cuántos commits revisar']) {
      expect(advanced.contains(screen.getByLabelText(label))).toBe(false);
    }
  });

  it('shows which GitHub repository is connected, and nothing another process decides', () => {
    renderAjustesGeneral();

    const github = within(screen.getByRole('group', { name: 'Repositorio de GitHub' }));
    expect(github.getByText('Conectado')).toBeTruthy();
    expect(github.getByText('acme/web')).toBeTruthy();
    expect(screen.queryByText('Lo que decide otro proceso')).toBeNull();
    expect(screen.queryByText('Documentos exentos del baseline')).toBeNull();
    expect(screen.queryByText('Versión del algoritmo de hash')).toBeNull();
  });

  it('says GitHub is not connected when there is no repository', () => {
    renderAjustesGeneral({ github_repository: null });

    expect(screen.getByText('No conectado')).toBeTruthy();
  });

  it('opens «Avanzado» when saving finds an error inside it', async () => {
    renderAjustesGeneral();

    await userEvent.clear(screen.getByLabelText('Candidatas a comparar'));
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect((screen.getByText('Avanzado').closest('details') as HTMLDetailsElement).open).toBe(true);
  });

  const checked = () => screen.queryAllByRole('radio').filter((radio) => radio.getAttribute('aria-checked') === 'true');

  it.each([
    [0.5, 1.05, /Solo casos claros/],
    [0.25, 1, /Más amplio/],
    [1_000_000, 1.05, /Nunca/],
  ])('marks the triage choice that matches score %s and margin %s', (score, margin, name) => {
    renderAjustesGeneral({ triage: { ...FULL_SETTINGS.triage, auto_link_min_score: score, auto_link_margin: margin } });

    expect(checked()).toEqual([screen.getByRole('radio', { name })]);
  });

  it('shows «personalizado», with no choice marked, for any other numbers', () => {
    renderAjustesGeneral({ triage: { ...FULL_SETTINGS.triage, auto_link_min_score: 0.8 } });

    expect(checked()).toEqual([]);
    expect(screen.getByText(/Personalizado/)).toBeTruthy();
  });

  it.each([
    [/Nunca/, '1000000', '1.05'],
    [/Más amplio/, '0.25', '1'],
    [/Solo casos claros/, '0.5', '1.05'],
  ])('writes the numbers of %s without touching candidates or terms', async (name, score, margin) => {
    renderAjustesGeneral({ triage: { auto_link_min_score: 0.8, auto_link_margin: 1.05, max_candidates: 9, min_matched_terms: 4 } });

    await userEvent.click(screen.getByRole('radio', { name }));

    expect(screen.getByLabelText('Puntaje mínimo del candidato')).toHaveProperty('value', score);
    expect(screen.getByLabelText('Ventaja sobre el segundo')).toHaveProperty('value', margin);
    expect(screen.getByLabelText('Candidatas a comparar')).toHaveProperty('value', '9');
    expect(screen.getByLabelText('Términos en común')).toHaveProperty('value', '4');
  });
});
