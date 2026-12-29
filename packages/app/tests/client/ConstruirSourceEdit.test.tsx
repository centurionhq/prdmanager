// @vitest-environment jsdom
/** WO-955: a change of the source asked in the chat is said there, with its «Deshacer» and why it was refused. */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { ConstruirDesignEdit, DesignProject } from '@prdm/contracts';
import { DesignChanges } from '../../src/routes/construir/DesignChanges.js';
import type { ConstruirState } from '../../src/routes/construir/turn-reducer.js';

afterEach(cleanup);

const design = { id: 'd1', title: 'Panel', revision: 2 } as DesignProject;
const edit: ConstruirDesignEdit = { designId: 'd1', revision: 2, screens: ['index.html'], variables: [], literals: [], source: { path: 'index.html', summary: 'Le puse un nombre al botón.' } };

function show(state: Partial<ConstruirState>) {
  render(
    <DesignChanges
      orgSlug="o"
      projectSlug="p"
      designs={[design]}
      state={{ designEdits: [], designWork: null, items: [], busy: false, error: null, finishReason: 'stop', ...state } as unknown as ConstruirState}
      label={() => undefined}
      onChanged={() => {}}
      onVersions={() => {}}
      onRetry={() => {}}
      onUnlocked={() => {}}
    />,
  );
}

describe('a change of the source from the chat (WO-955)', () => {
  test('names the screen, what was done and offers to undo it', () => {
    show({ designEdits: [edit] });

    expect(screen.getByText('Cambió el código de index.html · versión 2')).toBeTruthy();
    expect(screen.getByText('Le puse un nombre al botón.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Deshacer/ })).toBeTruthy();
  });

  test('a refused change of an element says why and that nothing changed', () => {
    show({
      designWork: { designId: 'd1', status: 'failed', screens: ['index.html'], elementId: 'go', revision: null },
      items: [{ kind: 'activity', toolName: 'edit_design_element', errorCode: 'invalid_attribute' }],
    } as unknown as Partial<ConstruirState>);

    expect(screen.getByText(/las pantallas no admiten código.*No cambió nada/)).toBeTruthy();
  });
});
