/**
 * WO-857 (SDD-134/FR-088): the setup steps, as pure data.
 *
 * What the screen tells a person to copy has to work as written: the `.prdm.yaml` it offers is parsed here with
 * `@prdm/core` (which `packages/app/src` may not import), and no command may carry the token.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRemoteProjectFile } from '@prdm/core';
import { PLUGIN_UPDATE_COMMAND, developerSetupSteps, type SetupStepId } from '../../src/routes/construir/developer-setup.js';

const SETUP = { orgSlug: 'acme', projectSlug: 'web', projectId: 'prj_0123456789abcdef', projectName: 'Web: "nueva"', origin: 'https://centurion.example' };

function step(id: SetupStepId, target = SETUP) {
  const found = developerSetupSteps(target).find((s) => s.id === id);
  if (!found) throw new Error(`no step ${id}`);
  return found;
}

const allText = (id: SetupStepId): string => step(id).blocks.map((b) => b.text).join('\n');

describe('developerSetupSteps (WO-857)', () => {
  it('is four steps in the order a person does them', () => {
    expect(developerSetupSteps(SETUP).map((s) => s.id)).toEqual(['credencial', 'instalar', 'token', 'repositorio']);
  });

  it('installs the plugin from this server with the two claude commands, and nothing that is not published', () => {
    expect(allText('instalar')).toBe('claude plugin marketplace add https://centurion.example/plugins/centurion.git\nclaude plugin install centurion@centurion');
    expect(JSON.stringify(developerSetupSteps(SETUP))).not.toMatch(/prdm (login|link|hooks|mcp-proxy)/);
  });

  it('enters the token through the masked plugin prompt', () => {
    expect(step('token').blocks[0]?.text).toBe('/plugin configure centurion@centurion');
  });

  it('offers a terminal way that never writes the token in the command, on a single line so a paste cannot be read as the token', () => {
    const command = step('token').blocks[1]?.text ?? '';
    expect(command).not.toContain('\n');
    expect(command).toMatch(/^read -rs CENTURION_TOKEN && /);
    expect(command).toContain('claude plugin configure centurion@centurion --values-stdin');
    expect(command).toMatch(/; unset CENTURION_TOKEN$/);
    expect(command).not.toMatch(/--config|prdm_pat_/);
  });

  it('offers a .prdm.yaml for this project that the server side accepts, whatever the project is called', () => {
    const parsed = parseRemoteProjectFile(allText('repositorio'));
    expect(parsed.project).toEqual({ id: SETUP.projectId, name: SETUP.projectName });
    expect(parsed.remote).toMatchObject({ server: SETUP.origin, org: 'acme', project: 'web' });
  });

  it('says to restart Claude Code after saving the token', () => {
    expect(step('token').body).toMatch(/Después de guardarla, reiniciá Claude Code/);
  });

  it('says the server has to be https, except on this machine', () => {
    expect(step('instalar').body).toContain('https, salvo en localhost, 127.0.0.1 o [::1]');
  });
});

describe('detailed guide (WO-1214)', () => {
  const readme = readFileSync(resolve(import.meta.dirname, '../../../../docs/guide.es.md'), 'utf8');

  it('gives the same command the screen gives to bring a new version of the plugin', () => {
    expect(readme).toContain(PLUGIN_UPDATE_COMMAND);
  });

  it('tells whoever builds how the designs reach them', () => {
    const section = readme.slice(readme.indexOf('### Diseños para quien construye'), readme.indexOf('### `@prdm/app`'));
    for (const term of ['Diseños para quien construye', 'versión aprobada', 'get_work_order_context', 'diff_design', 'sin versión aprobada', 'Pantalla: <diseño>/<ruta>', 'mcp:read']) {
      expect(section).toContain(term);
    }
  });
});

