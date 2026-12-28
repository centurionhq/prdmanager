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

  it('tells in the listing that commits need the Refs trailer (WO-861)', () => {
    expect(marketplace().plugins[0].description).toContain('Refs:');
  });

  it('pins no version, so every commit reaches the users', () => {
    expect(marketplace().plugins[0]).not.toHaveProperty('version');
    expect(json(join(PLUGIN, '.claude-plugin/plugin.json'))).not.toHaveProperty('version');
  });
});

describe('centurion plugin: user configuration', () => {
  const userConfig = () => json(join(PLUGIN, '.claude-plugin/plugin.json')).userConfig;

  it('asks for the server URL and the token, and nothing per repository (WO-860)', () => {
    expect(Object.keys(userConfig())).toEqual(['server_url', 'token']);
    for (const option of Object.values(userConfig())) {
      expect(option).toMatchObject({ type: 'string', title: expect.any(String), description: expect.any(String) });
    }
  });

  it('defaults the server to the local one and keeps the token secret', () => {
    expect(userConfig().server_url.default).toBe('http://127.0.0.1:4601');
    expect(userConfig().token).toMatchObject({ required: true, sensitive: true });
    expect(userConfig().token).not.toHaveProperty('default');
  });
});

describe('centurion plugin: MCP server', () => {
  const server = () => json(join(PLUGIN, '.mcp.json')).mcpServers.centurion;

  it('runs the bundled proxy, giving it the server and the token from the user configuration only', () => {
    expect(server()).toEqual({
      command: 'node',
      args: ['${CLAUDE_PLUGIN_ROOT}/scripts/mcp-proxy.mjs'],
      env: { CENTURION_SERVER_URL: '${user_config.server_url}', CENTURION_TOKEN: '${user_config.token}' },
    });
  });
});
