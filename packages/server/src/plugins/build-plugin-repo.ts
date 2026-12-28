/**
 * Builds the bare git repository the server publishes as the plugin marketplace (WO-852), from the
 * repo's own `plugins/` directory: its contents become the root tree of a single commit on `main`.
 *
 * Only content committed at HEAD is published, read from git's object database and never from the working
 * tree: the repository is served publicly and its scripts run on users' machines, so an untracked file or an
 * edit in progress must not reach them. Without git or a checkout holding `plugins/`, there is no marketplace.
 *
 * Deterministic: the tree is assembled with plumbing commands, author/committer/date/message are fixed,
 * and git runs with a from-scratch environment, so the same commit always gives the same commit sha (a
 * restart does not look like a new release to a client).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PLUGIN_MANIFEST_PATH = 'centurion/.claude-plugin/plugin.json';
const COMMIT_IDENTITY = { name: 'Centurion', email: 'plugins@centurion.invalid', date: '1767225600 +0000' } as const;
const COMMIT_MESSAGE = 'centurion plugin marketplace\n';
/** Never served to the public, even if someone committed them. */
const UNPUBLISHED_NAME = /^(\.git|\.DS_Store|\.env(\..*)?|.*~|\..*\.sw[a-p])$/;
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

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

/** The files of `pluginsDir` as committed at HEAD of the checkout that contains it. */
function readCommittedFiles(pluginsDir: string): PublishedFile[] {
  // `isolatedGitEnv` drops any inherited GIT_DIR and friends, so `-C` alone decides which repository is read.
  const git = (args: string[]): Buffer =>
    execFileSync('git', ['--no-replace-objects', '-C', pluginsDir, ...args], {
      env: isolatedGitEnv({ GIT_NO_LAZY_FETCH: '1' }),
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const line = (args: string[]): string => git(args).toString('utf8').replace(/\n$/, '');

  let listing: string;
  try {
    const head = line(['rev-parse', '--verify', 'HEAD^{commit}']);
    const prefix = line(['rev-parse', '--show-prefix']);
    // `--full-tree`: otherwise ls-tree filters the listed tree by the directory it runs in.
    listing = git(['ls-tree', '-r', '-z', '--full-tree', `${head}:${prefix}`]).toString('utf8');
  } catch (error) {
    throw new Error(
      `cannot read the committed content of ${pluginsDir} with git (it needs the git binary and a checkout with plugins/ committed; the working tree is never published): ${(error as Error).message.trim()}`,
      { cause: error },
    );
  }

  return listing
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const tab = entry.indexOf('\t');
      const [mode, , sha] = entry.slice(0, tab).split(' ');
      const path = entry.slice(tab + 1);
      if (path.split('/').some((name) => UNPUBLISHED_NAME.test(name))) return [];
      if (mode !== '100644' && mode !== '100755') {
        throw new Error(`plugins/${path} is not a regular file (symlinks and submodules are never published)`);
      }
      return [{ path, mode, content: git(['cat-file', 'blob', sha!]) }];
    });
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
  const files = readCommittedFiles(pluginsDir).map((file) =>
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
 * committed `plugins/` in the deployment, no `git` binary) is reported and the server boots without it. */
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
