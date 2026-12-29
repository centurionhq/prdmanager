// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { PlantaDoors } from '../../../src/components/PlantaDoors/PlantaDoors.js';

afterEach(cleanup);

function renderDoors() {
  render(
    <MemoryRouter>
      <PlantaDoors orgSlug="acme" projectSlug="web" />
    </MemoryRouter>,
  );
  return screen.getByRole('navigation', { name: 'Conectá Claude Code o escribí un PRD' });
}

describe('PlantaDoors (FR-091)', () => {
  it('is titled with the two actions and offers exactly two doors', () => {
    const band = renderDoors();

    expect(within(band).getByRole('heading', { level: 2, name: 'Conectá Claude Code o escribí un PRD' })).toBeDefined();
    expect(within(band).getAllByRole('link')).toHaveLength(2);
    expect(within(band).queryByRole('button')).toBeNull();
  });

  it('opens the setup of the assistant, saying what it is for', () => {
    const door = within(renderDoors()).getByRole('link', { name: /^Conectar Claude Code o un agente/ });

    expect(door.getAttribute('href')).toBe('/o/acme/p/web/construir/developer');
    expect(door.textContent).toContain('para tomar un PRD y construir');
  });

  it('opens the chat to write', () => {
    const door = within(renderDoors()).getByRole('link', { name: 'Escribir un PRD o definiciones' });

    expect(door.getAttribute('href')).toBe('/o/acme/p/web/construir');
  });

  it('gives both doors the same look, neither being the primary one', () => {
    const [first, second] = within(renderDoors()).getAllByRole('link');

    expect(first!.className).toBe(second!.className);
    expect(first!.className).not.toMatch(/primary/);
  });
});
