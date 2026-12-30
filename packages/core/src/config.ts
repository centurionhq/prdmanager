import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { isIPv4 } from 'node:net';
import { parse as parseDotenv } from 'dotenv';
import { z } from 'zod';
import type { ProjectSettings } from './engine.js';
import type { FalkorConfig } from './graph/falkor/client.js';
import { parseProjectFile } from './project/file.js';
import {
  DEFAULT_AUTHORING,
  DEFAULT_GIT,
  DEFAULT_LIFECYCLE,
  type AuthoringSettings,
  type FolderMap,
  type GitSettings,
  type LifecycleSettings,
  type ProjectRef,
} from './project/types.js';
import { foldersForDocsDir } from './scaffold/folders.js';

const MANDATORY_IGNORE = ['node_modules/**', '.git/**', 'dist/**', 'coverage/**', '.docker/**', '.prdm/**'];

const fileSchema = z.object({
  docsDir: z.string().min(1).default('docs'),
  ignore: z.array(z.string().min(1)).default([]),
  gitMaxCommits: z.number().int().positive().max(100_000).default(500),
  triage: z
    .object({
      autoLinkMinScore: z.number().positive().default(0.5),
      autoLinkMargin: z.number().min(1).default(1.05),
      maxCandidates: z.number().int().min(1).max(50).default(5),
      minMatchedTerms: z.number().int().min(0).default(2),
    })
    .prefault({}),
});

export interface PrdmConfig {
  root: string;
  project: ProjectRef;
  folders: FolderMap;
  git: GitSettings;
  lifecycle: LifecycleSettings;
  authoring: AuthoringSettings;
  docsDir: string;
  ignore: string[];
  gitMaxCommits: number;
  triage: { autoLinkMinScore: number; autoLinkMargin: number; maxCandidates: number; minMatchedTerms: number };
  falkor: FalkorConfig;
}

interface LoadedSettings {
  settings: ProjectSettings;
  /**
   * The exact value `PrdmConfig.root` must carry for this branch: `.prdm.yaml` mode realpath's it (same value
   * as `settings.project.root`); legacy mode intentionally does not (only `legacyProject`'s own `.root`, inside
   * `settings.project`, is realpath'd) — a preexisting quirk preserved here rather than "fixed" (WO-127 is a
   * pure extraction, not a behavior change).
   */
  root: string;
}

/**
 * Everything `loadConfig` needs except the graph (WO-127/SDD-007): `.prdm.yaml`/`prdm.config.json` parsing, folders,
 * lifecycle, authoring, ignore globs and triage settings. Never reads `.env` or requires `FALKORDB_PASSWORD`, so a
 * remote/SaaS profile (whose settings come from `projects.settings`, not this repo's files) can still reuse the
 * exact same local-file parsing without ever needing a graph connection.
 */
export function loadProjectSettings(root: string): ProjectSettings {
  return loadSettings(root).settings;
}

function loadSettings(root: string): LoadedSettings {
  const rootAbs = resolve(root);
  // `.prdm.yaml` (WO-017) takes priority over the legacy `prdm.config.json`: when both exist, the JSON file is
  // ignored outright (never merged), so a stale file left over from `prdm init --adopt` cannot resurrect settings.
  const projectFilePath = join(rootAbs, '.prdm.yaml');
  if (existsSync(projectFilePath)) return settingsFromProjectFile(rootAbs, readFileSync(projectFilePath, 'utf8'));
  return settingsFromLegacyConfig(rootAbs);
}

function settingsFromProjectFile(rootAbs: string, src: string): LoadedSettings {
  const file = parseProjectFile(src);
  const root = existsSync(rootAbs) ? realpathSync(rootAbs) : rootAbs;
  const settings: ProjectSettings = {
    project: { id: file.project.id, name: file.project.name, root },
    folders: file.folders,
    git: file.git,
    lifecycle: file.lifecycle,
    authoring: file.authoring,
    docsDir: file.docsDir,
    ignore: [...new Set([...MANDATORY_IGNORE, ...file.ignore])],
    gitMaxCommits: file.git.maxCommits,
    triage: file.triage,
  };
  return { settings, root };
}

function settingsFromLegacyConfig(rootAbs: string): LoadedSettings {
  const file = readConfigFile(join(rootAbs, 'prdm.config.json'));
  const settings: ProjectSettings = {
    project: legacyProject(rootAbs),
    folders: foldersForDocsDir(file.docsDir),
    git: { ...DEFAULT_GIT, maxCommits: file.gitMaxCommits },
    lifecycle: DEFAULT_LIFECYCLE,
    authoring: DEFAULT_AUTHORING,
    docsDir: file.docsDir,
    ignore: [...new Set([...MANDATORY_IGNORE, ...file.ignore])],
    gitMaxCommits: file.gitMaxCommits,
    triage: file.triage,
  };
  return { settings, root: rootAbs };
}

/** Reads the FalkorDB settings from the real environment or this repository's `.env`, refusing a non-local host
 * without an explicit opt-in (see `assertLocalFalkor`). Exported because it never touches `.prdm.yaml`. */
export function loadFalkorConfig(rootAbs: string, env: NodeJS.ProcessEnv): FalkorConfig {
  const dotenvPath = join(rootAbs, '.env');
  const dotenv = existsSync(dotenvPath) ? parseDotenv(readFileSync(dotenvPath)) : {};
  const get = (key: string): string | undefined => env[key] ?? dotenv[key];

  const password = get('FALKORDB_PASSWORD');
  if (!password) throw new Error('FALKORDB_PASSWORD is not set (define it in .env or the environment)');

  const host = get('FALKORDB_HOST') || '127.0.0.1';
  // The opt-in is read only from the real process environment: a repository's `.env` must never be able to
  // self-authorize a remote host, nor redirect a password supplied by the environment.
  assertLocalFalkor(host, env.PRDM_ALLOW_REMOTE_FALKORDB === '1', { hostFromRealEnv: env.FALKORDB_HOST !== undefined, passwordFromRealEnv: env.FALKORDB_PASSWORD !== undefined });
  const port = Number(get('PRDM_FALKORDB_PORT') || 6379);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PRDM_FALKORDB_PORT is not a valid port');
  // Only the test suite sets it, to keep the graphs of each run apart.
  const namespace = env.FALKORDB_GRAPH_NAMESPACE;
  return { host, port, password, ...(namespace ? { namespace } : {}) };
}

/** Full local loader: `loadProjectSettings` plus the graph connection this process needs to run `Engine`. */
export function loadConfig(root: string, env: NodeJS.ProcessEnv = process.env): PrdmConfig {
  const { settings, root: resolvedRoot } = loadSettings(root);
  const falkor = loadFalkorConfig(resolve(root), env);
  return { root: resolvedRoot, ...settings, falkor };
}

/** Interim identity for roots without .prdm.yaml (replaced by project discovery in WO-017): stable per checkout path. */
function legacyProject(rootAbs: string): ProjectRef {
  const root = existsSync(rootAbs) ? realpathSync(rootAbs) : rootAbs;
  const id = `prj_${createHash('sha256').update(root).digest('hex').slice(0, 16)}`;
  return { id, name: basename(root), root };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export interface FalkorHostOrigin {
  /** `true` when `FALKORDB_HOST` came from the real process environment rather than the repository's `.env`. */
  hostFromRealEnv: boolean;
  /** `true` when `FALKORDB_PASSWORD` came from the real process environment rather than the repository's `.env`. */
  passwordFromRealEnv: boolean;
}

/** The password travels in clear to whatever host a repository's .env names, so remote hosts need an explicit opt-in. */
export function assertLocalFalkor(host: string, allowRemote: boolean, origin: FalkorHostOrigin): void {
  if (LOOPBACK_HOSTS.has(host) || (isIPv4(host) && host.startsWith('127.'))) return;
  if (!allowRemote) throw new Error(`FALKORDB_HOST points to non-local host "${host}"; set PRDM_ALLOW_REMOTE_FALKORDB=1 to allow it`);
  if (!origin.hostFromRealEnv && origin.passwordFromRealEnv) {
    throw new Error(
      `FALKORDB_HOST points to non-local host "${host}" and is set in .env while FALKORDB_PASSWORD comes from the environment; ` +
        'set FALKORDB_HOST in the environment too before allowing a remote host',
    );
  }
}

function readConfigFile(path: string): z.infer<typeof fileSchema> {
  if (!existsSync(path)) return fileSchema.parse({});
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`prdm.config.json is not valid JSON: ${(err as Error).message}`);
  }
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`prdm.config.json is invalid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}
