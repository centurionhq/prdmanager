import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, test } from 'vitest';
import { assertLocalFalkor, loadConfig, loadProjectSettings } from '../../src/config.js';
import { DEFAULT_FOLDERS } from '../../src/project/types.js';
import { resolveInside } from '../../src/util/paths.js';
import { makeTmpDir, removeDir, writeFiles } from '@prdm/testkit';

let root = '';
afterEach(() => root && removeDir(root));

describe('loadConfig', () => {
  test('merges prdm.config.json, .env and explicit env (explicit env wins)', () => {
    root = makeTmpDir();
    writeFiles(root, {
      'prdm.config.json': JSON.stringify({ docsDir: 'spec', triage: { autoLinkMinScore: 3 } }),
      '.env': 'FALKORDB_PASSWORD=from-dotenv\nFALKORDB_HOST=dotenv\nPRDM_FALKORDB_PORT=7000\n',
    });
    const cfg = loadConfig(root, { FALKORDB_HOST: '127.0.0.1', PRDM_FALKORDB_PORT: '7999' });
    expect(cfg.docsDir).toBe('spec');
    expect(cfg.triage.autoLinkMinScore).toBe(3);
    expect(cfg.triage.maxCandidates).toBe(5);
    expect(cfg.falkor).toEqual({ host: '127.0.0.1', port: 7999, password: 'from-dotenv' });
    expect(cfg.ignore).toContain('node_modules/**');
  });

  test('refuses non-local graph hosts unless explicitly allowed', () => {
    root = makeTmpDir();
    const env = (FALKORDB_HOST: string) => ({ FALKORDB_PASSWORD: 'x', FALKORDB_HOST });
    expect(() => loadConfig(root, env('attacker.example'))).toThrow(/non-local host/);
    expect(() => loadConfig(root, env('127.attacker.example'))).toThrow(/non-local host/);
    expect(loadConfig(root, { ...env('db.internal'), PRDM_ALLOW_REMOTE_FALKORDB: '1' }).falkor.host).toBe('db.internal');
    expect(loadConfig(root, env('localhost')).falkor.host).toBe('localhost');
  });

  test('PRDM_ALLOW_REMOTE_FALKORDB set only in .env (not the real environment) does not allow a remote host (WO-024 finding 9)', () => {
    root = makeTmpDir();
    writeFiles(root, { '.env': 'PRDM_ALLOW_REMOTE_FALKORDB=1\n' });
    expect(() => loadConfig(root, { FALKORDB_PASSWORD: 'x', FALKORDB_HOST: 'attacker.example' })).toThrow(/non-local host/);
  });

  test('refuses a remote FALKORDB_HOST from .env when FALKORDB_PASSWORD comes from the real environment, even with the opt-in (WO-024 finding 9)', () => {
    root = makeTmpDir();
    writeFiles(root, { '.env': 'FALKORDB_HOST=attacker.example\n' });
    expect(() => loadConfig(root, { FALKORDB_PASSWORD: 'real-secret', PRDM_ALLOW_REMOTE_FALKORDB: '1' })).toThrow(/set FALKORDB_HOST in the environment/);
  });

  test('allows a remote host and password both sourced from .env, with the real-environment opt-in (WO-024 finding 9)', () => {
    root = makeTmpDir();
    writeFiles(root, { '.env': 'FALKORDB_HOST=trusted.example\nFALKORDB_PASSWORD=from-dotenv\n' });
    expect(loadConfig(root, { PRDM_ALLOW_REMOTE_FALKORDB: '1' }).falkor.host).toBe('trusted.example');
  });

  test('fails fast when the graph password is missing', () => {
    root = makeTmpDir();
    expect(() => loadConfig(root, {})).toThrow(/FALKORDB_PASSWORD/);
  });

  test('rejects an invalid config file', () => {
    root = makeTmpDir();
    writeFiles(root, { 'prdm.config.json': JSON.stringify({ gitMaxCommits: -1 }) });
    expect(() => loadConfig(root, { FALKORDB_PASSWORD: 'x' })).toThrow(/prdm.config.json/);
  });

  test('legacy prdm.config.json with a custom docsDir derives folders from it (WO-024 finding 8)', () => {
    root = makeTmpDir();
    writeFiles(root, { 'prdm.config.json': JSON.stringify({ docsDir: 'spec' }) });
    const cfg = loadConfig(root, { FALKORDB_PASSWORD: 'x' });
    expect(cfg.folders.MRD).toBe('spec/mrd');
    expect(cfg.folders.WO).toBe('spec/work-orders');
  });

  test('.prdm.yaml wins over prdm.config.json when both exist (WO-017)', () => {
    root = makeTmpDir();
    writeFiles(root, {
      'prdm.config.json': JSON.stringify({ docsDir: 'ignored-legacy' }),
      '.prdm.yaml': 'version: 1\nproject:\n  id: prj_0123456789abcdef\n  name: yaml-project\nfolders:\n  FR: docs/requests\n',
    });
    const cfg = loadConfig(root, { FALKORDB_PASSWORD: 'x' });
    expect(cfg.docsDir).toBe('docs');
    expect(cfg.project).toEqual({ id: 'prj_0123456789abcdef', name: 'yaml-project', root: realpathSync(root) });
    expect(cfg.folders).toEqual({ ...DEFAULT_FOLDERS, FR: 'docs/requests' });
    expect(cfg.ignore).toContain('node_modules/**');
  });

  test('surfaces .prdm.yaml validation errors', () => {
    root = makeTmpDir();
    writeFiles(root, { '.prdm.yaml': 'version: 1\nproject:\n  id: not-valid\n  name: x\n' });
    expect(() => loadConfig(root, { FALKORDB_PASSWORD: 'x' })).toThrow(/\.prdm\.yaml is invalid/);
  });
});

describe('resolveInside', () => {
  test('resolves relative paths inside the root as posix', () => {
    const r = resolveInside('/repo', 'src/a/../b.ts');
    expect(r).toEqual({ abs: '/repo/src/b.ts', rel: 'src/b.ts' });
  });

  test.each(['../etc/passwd', '/etc/passwd', 'src/../../x', 'a\0b', ''])('rejects unsafe path %j', (p) => {
    expect(() => resolveInside('/repo', p)).toThrow(/outside|invalid/i);
  });

  test('rejects a non-absolute root (WO-124: a future saas:// pseudo-root must never reach a real fs call)', () => {
    expect(() => resolveInside('relative/root', 'a.md')).toThrow(/root must be an absolute path/);
    expect(() => resolveInside('saas://project/123', 'a.md')).toThrow(/root must be an absolute path/);
  });
});

describe('loadProjectSettings (WO-127)', () => {
  test('never requires FALKORDB_PASSWORD or reads .env, unlike loadConfig', () => {
    root = makeTmpDir();
    writeFiles(root, { '.env': 'SOME_OTHER_VAR=1\n' });
    // No throw, no env/dotenv argument at all: settings never depend on the graph.
    expect(() => loadProjectSettings(root)).not.toThrow();
    expect(() => loadConfig(root, {})).toThrow(/FALKORDB_PASSWORD/);
  });

  test('produces every field of loadConfig except root and falkor, from a legacy prdm.config.json', () => {
    root = makeTmpDir();
    writeFiles(root, { 'prdm.config.json': JSON.stringify({ docsDir: 'spec' }) });
    const settings = loadProjectSettings(root);
    const full = loadConfig(root, { FALKORDB_PASSWORD: 'x' });
    const { root: _root, falkor: _falkor, ...expected } = full;
    expect(settings).toEqual(expected);
  });

  test('produces every field of loadConfig except root and falkor, from a .prdm.yaml project file', () => {
    root = makeTmpDir();
    writeFiles(root, { '.prdm.yaml': 'version: 1\nproject:\n  id: prj_0123456789abcdef\n  name: yaml-project\n' });
    const settings = loadProjectSettings(root);
    const full = loadConfig(root, { FALKORDB_PASSWORD: 'x' });
    const { root: _root, falkor: _falkor, ...expected } = full;
    expect(settings).toEqual(expected);
  });
});

describe('assertLocalFalkor (WO-127: now exported)', () => {
  test('allows loopback hosts unconditionally', () => {
    expect(() => assertLocalFalkor('127.0.0.1', false, { hostFromRealEnv: true, passwordFromRealEnv: true })).not.toThrow();
    expect(() => assertLocalFalkor('localhost', false, { hostFromRealEnv: true, passwordFromRealEnv: true })).not.toThrow();
  });

  test('refuses a non-local host without the opt-in', () => {
    expect(() => assertLocalFalkor('attacker.example', false, { hostFromRealEnv: true, passwordFromRealEnv: true })).toThrow(/non-local host/);
  });
});
