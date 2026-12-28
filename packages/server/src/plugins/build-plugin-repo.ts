/**
 * Builds the bare git repository the server publishes as the plugin marketplace (WO-852), from the
 * repo's own `plugins/` directory: its contents become the root tree of a single commit on `main`.
 *
 * Deterministic: the tree is assembled with plumbing commands, author/committer/date/message are fixed,
 * and git runs with a from-scratch environment, so the same files always give the same commit sha (a
 * restart does not look like a new release to a client).
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PLUGIN_MANIFEST_PATH = 'centurion/.claude-plugin/plugin.json';
const COMMIT_IDENTITY = { name: 'Centurion', email: 'plugins@centurion.invalid', date: '1767225600 +0000' } as const;
const COMMIT_MESSAGE = 'centurion plugin marketplace\n';
/** Untracked leftovers of a working checkout that must never be served to the public. */
const UNPUBLISHED_NAME = /^(\.git|\.DS_Store|\.env(\..*)?|.*~|\..*\.sw[a-p])$/;
const GIT_TIMEOUT_MS = 30_000;

/**
 * The only environment any git process of the plugin server gets. Built from nothing rather than copied
 * from `process.env`: no user or system config (hence no hooks, filters or `packObjectsHook`), no
 * inherited `GIT_DIR`, and none of the server's own secrets.
 */
export function isolatedGitEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: '/dev/null',
    XDG_CONFIG_HOME: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    LC_ALL: 'C',
    ...extra,
  };
}

interface PublishedFile {
  path: string;
  mode: '100644' | '100755';
  content: Buffer;
}

function readPublishedFiles(root: string, prefix = ''): PublishedFile[] {
  const files: PublishedFile[] = [];
  for (const name of readdirSync(join(root, prefix))) {
    if (UNPUBLISHED_NAME.test(name)) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    const stats = lstatSync(join(root, path));
    if (stats.isDirectory()) {
      files.push(...readPublishedFiles(root, path));
    } else if (stats.isFile()) {
      files.push({ path, mode: stats.mode & 0o100 ? '100755' : '100644', content: readFileSync(join(root, path)) });
    } else {
      throw new Error(`plugins/${path} is not a regular file (symlinks are never published)`);
    }
  }
  return files;
}

function withoutCredentialsOrTrailingSlash(publicUrl: string): string {
  const url = new URL(publicUrl);
  url.username = '';
  url.password = '';
  return url.href.replace(/\/+$/, '');
}

function withServerUrlDefault(file: PublishedFile, publicUrl: string): PublishedFile {
  const manifest = JSON.parse(file.content.toString('utf8')) as { userConfig?: { server_url?: Record<string, unknown> } };
  const serverUrl = manifest.userConfig?.server_url;
  if (!serverUrl) return file;
  const userConfig = { ...manifest.userConfig, server_url: { ...serverUrl, default: withoutCredentialsOrTrailingSlash(publicUrl) } };
  return { ...file, content: Buffer.from(`${JSON.stringify({ ...manifest, userConfig }, null, 2)}\n`) };
}

export interface BuildPluginRepoOptions {
  pluginsDir: string;
  /** Where the bare repository is created; must not exist yet. */
  repoDir: string;
  publicUrl?: string;
}

export function buildPluginRepo({ pluginsDir, repoDir, publicUrl }: BuildPluginRepoOptions): { commit: string } {
  const files = readPublishedFiles(pluginsDir).map((file) =>
    publicUrl && file.path === PLUGIN_MANIFEST_PATH ? withServerUrlDefault(file, publicUrl) : file,
  );

  const identityEnv = isolatedGitEnv({
    GIT_AUTHOR_NAME: COMMIT_IDENTITY.name,
    GIT_AUTHOR_EMAIL: COMMIT_IDENTITY.email,
    GIT_AUTHOR_DATE: COMMIT_IDENTITY.date,
    GIT_COMMITTER_NAME: COMMIT_IDENTITY.name,
    GIT_COMMITTER_EMAIL: COMMIT_IDENTITY.email,
    GIT_COMMITTER_DATE: COMMIT_IDENTITY.date,
  });
  const git = (args: string[], input?: Buffer | string): string =>
    execFileSync('git', args, { env: identityEnv, input, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const inRepo = (args: string[], input?: Buffer | string): string => git(['--git-dir', repoDir, ...args], input);

  // `--template=` (empty): no sample or templated hooks end up in the served repository.
  git(['init', '--quiet', '--bare', '--template=', '--initial-branch=main', repoDir]);
  const indexInfo = files.map((file) => `${file.mode} ${inRepo(['hash-object', '-w', '--stdin', '--no-filters'], file.content)}\t${file.path}\0`).join('');
  inRepo(['update-index', '--add', '-z', '--index-info'], indexInfo);
  const tree = inRepo(['write-tree']);
  const commit = inRepo(['commit-tree', tree], COMMIT_MESSAGE);
  inRepo(['update-ref', 'refs/heads/main', commit]);
  rmSync(join(repoDir, 'index'), { force: true });

  return { commit };
}

export interface PreparedPluginRepo {
  repoDir: string;
  dispose: () => void;
}

/** Startup wrapper: builds into a fresh temp directory. The marketplace is an extra, so a failure (no
 * `plugins/` in the deployment, no `git` binary) is reported and the server boots without it. */
export function preparePluginRepo(
  options: Omit<BuildPluginRepoOptions, 'repoDir'>,
  onError: (error: unknown) => void,
): PreparedPluginRepo | undefined {
  const workDir = mkdtempSync(join(tmpdir(), 'prdm-plugin-repo-'));
  const dispose = (): void => rmSync(workDir, { recursive: true, force: true });
  try {
    const repoDir = join(workDir, 'centurion.git');
    buildPluginRepo({ ...options, repoDir });
    return { repoDir, dispose };
  } catch (error) {
    dispose();
    onError(error);
    return undefined;
  }
}
