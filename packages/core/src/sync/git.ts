import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;
const RECORD = '\x1e';
const FIELD = '\x1f';
const WO_ID = /^WO-\d{3,}$/;

export interface CommitInfo {
  sha: string;
  author: string;
  date: string;
  subject: string;
  refs: string[];
  files: string[];
  /** This commit's actual parent commit sha(s), exactly as `git log --format='%P'` reports them: one
   * parent for a normal commit, two-plus for a merge, zero for history's very first commit. Carried
   * through to `CodeReportRequest.commits[].parents` (SDD-010, WO-231) so the server can verify a real
   * ancestry chain instead of trusting flat `sha` membership alone. */
  parents: string[];
  /** How a server-side ledger learned of this commit; absent for one read from local git. */
  trust?: 'baseline' | 'preview' | 'import';
}

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, maxBuffer: MAX_BUFFER, encoding: 'utf8' });
    return stdout;
  } catch {
    return null;
  }
}

export async function isGitRepo(root: string): Promise<boolean> {
  return (await git(root, ['rev-parse', '--is-inside-work-tree']))?.trim() === 'true';
}

/** The prdm root may be a subdirectory of the git top-level; git reports paths relative to the latter. */
async function repoPrefix(root: string): Promise<string> {
  return (await git(root, ['rev-parse', '--show-prefix']))?.trim() ?? '';
}

export async function readCommit(root: string, sha: string): Promise<CommitInfo | null> {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return null;
  const prefix = await repoPrefix(root);
  const format = `${RECORD}%H${FIELD}%P${FIELD}%an${FIELD}%aI${FIELD}%s${FIELD}%B${FIELD}`;
  const out = await git(root, ['log', '-1', '--name-only', '--no-renames', `--format=${format}`, `${sha}^{commit}`, '--']);
  const chunk = out?.split(RECORD).find((c) => c.trim() !== '');
  return chunk ? parseCommit(chunk, prefix) : null;
}

export async function readCommits(root: string, maxCount: number): Promise<CommitInfo[]> {
  if (!(await isGitRepo(root)) || (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])) === null) return [];
  const prefix = await repoPrefix(root);
  const format = `${RECORD}%H${FIELD}%P${FIELD}%an${FIELD}%aI${FIELD}%s${FIELD}%B${FIELD}`;
  const out = await git(root, ['log', `--max-count=${Math.max(1, Math.floor(maxCount))}`, '--name-only', '--no-renames', `--format=${format}`]);
  if (!out) return [];
  return out
    .split(RECORD)
    .filter((chunk) => chunk.trim() !== '')
    .map((chunk) => parseCommit(chunk, prefix));
}

/**
 * Every commit in `range` (`<base>..<head>`, oldest first), for `prdm check commits --range`'s remote
 * mode (SDD-010, WO-198): unlike `readCommits`, this is bounded by the range itself, not a max count off
 * current `HEAD`. A merge commit's `files` comes out empty (git's own `--name-only` default for merges,
 * with no `-m`/`--first-parent`), the same conservative "exempt unless conflicted" a merge already gets
 * in local mode.
 */
export async function readCommitsInRange(root: string, range: string): Promise<CommitInfo[]> {
  if (!(await isGitRepo(root))) return [];
  const prefix = await repoPrefix(root);
  const format = `${RECORD}%H${FIELD}%P${FIELD}%an${FIELD}%aI${FIELD}%s${FIELD}%B${FIELD}`;
  const out = await git(root, ['log', '--reverse', '--name-only', '--no-renames', `--format=${format}`, range]);
  if (!out) return [];
  return out
    .split(RECORD)
    .filter((chunk) => chunk.trim() !== '')
    .map((chunk) => parseCommit(chunk, prefix));
}

function parseCommit(chunk: string, prefix: string): CommitInfo {
  const [sha = '', parentsField = '', author = '', date = '', subject = '', body = '', filesBlock = ''] = chunk.split(FIELD);
  const files = filesBlock
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
    .filter((f) => f.startsWith(prefix))
    .map((f) => f.slice(prefix.length));
  const parents = parentsField.split(' ').filter(Boolean);
  return { sha, author, date, subject, refs: parseRefs(body), files, parents };
}

export function parseRefs(message: string): string[] {
  const refs = new Set<string>();
  for (const line of message.split('\n')) {
    const trimmed = line.trimStart();
    if (trimmed.slice(0, 5).toLowerCase() !== 'refs:') continue;
    for (const raw of trimmed.slice(5).split(/[\s,;]+/)) {
      const token = raw.replace(/[.,;:)]+$/, '');
      if (WO_ID.test(token)) refs.add(token);
    }
  }
  return [...refs];
}

/** The current branch name, or `null` in detached HEAD (or outside a git repo) — a remote-mode caller
 * (SDD-010, WO-195) falls back to whatever its CI provider's own env vars say in that case. */
export async function currentBranch(root: string): Promise<string | null> {
  if (!(await isGitRepo(root))) return null;
  const name = (await git(root, ['branch', '--show-current']))?.trim();
  return name && name.length > 0 ? name : null;
}

export async function dirtyPaths(root: string): Promise<Set<string>> {
  if (!(await isGitRepo(root))) return new Set();
  const prefix = await repoPrefix(root);
  const out = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const paths = new Set<string>();
  if (!out) return paths;
  const entries = out.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? '';
    if (entry.length < 4) continue;
    const path = entry.slice(3);
    if (path.startsWith(prefix)) paths.add(path.slice(prefix.length));
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return paths;
}
