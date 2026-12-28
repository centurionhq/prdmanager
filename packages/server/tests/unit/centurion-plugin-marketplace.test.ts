/**
 * WO-846: the `centurion` marketplace and the plugin's connection to the remote MCP. These files are read by
 * Claude Code, not by this repo's code, so their contract is pinned here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MARKETPLACE_ROOT = resolve(import.meta.dirname, '../../../../plugins');
const PLUGIN = join(MARKETPLACE_ROOT, 'centurion');
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('centurion marketplace', () => {
  const marketplace = () => json(join(MARKETPLACE_ROOT, '.claude-plugin/marketplace.json'));

  it('is named centurion and has an owner', () => {
    expect(marketplace()).toMatchObject({ name: 'centurion', owner: { name: expect.any(String) } });
  });

  it('lists the centurion plugin with a source that resolves from the marketplace root', () => {
    const [entry, ...rest] = marketplace().plugins;
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ name: 'centurion', source: './centurion' });
    expect(existsSync(join(MARKETPLACE_ROOT, entry.source, '.claude-plugin/plugin.json'))).toBe(true);
  });

  it('pins no version, so every commit reaches the users', () => {
    expect(marketplace().plugins[0]).not.toHaveProperty('version');
    expect(json(join(PLUGIN, '.claude-plugin/plugin.json'))).not.toHaveProperty('version');
  });
});

describe('centurion plugin: user configuration', () => {
  const userConfig = () => json(join(PLUGIN, '.claude-plugin/plugin.json')).userConfig;

  it('asks for the server URL, the project and the token, and nothing else', () => {
    expect(Object.keys(userConfig())).toEqual(['server_url', 'project_id', 'token']);
    for (const option of Object.values(userConfig())) {
      expect(option).toMatchObject({ type: 'string', title: expect.any(String), description: expect.any(String) });
    }
  });

  it('defaults the server to the local one, requires the project and keeps the token secret', () => {
    expect(userConfig().server_url.default).toBe('http://127.0.0.1:4601');
    expect(userConfig().project_id.required).toBe(true);
    expect(userConfig().token).toMatchObject({ required: true, sensitive: true });
    expect(userConfig().token).not.toHaveProperty('default');
  });
});

describe('centurion plugin: MCP server', () => {
  const server = () => json(join(PLUGIN, '.mcp.json')).mcpServers.centurion;

  it('connects over HTTP to the configured project, which an environment variable can override', () => {
    expect(server()).toMatchObject({
      type: 'http',
      url: '${user_config.server_url}/mcp/${CENTURION_PROJECT_ID:-${user_config.project_id}}',
    });
  });

  it('authenticates with the configured token and writes no literal secret', () => {
    expect(server().headers).toEqual({ Authorization: 'Bearer ${user_config.token}' });
  });
});
