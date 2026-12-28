/**
 * What the `git commit` invocations of a Bash command would record (WO-861), read from the command line, the
 * files it names and, for `--amend --no-edit`, the current HEAD. Nothing from the command is executed; git is
 * only asked to print HEAD's message.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import process from 'node:process';
import { parseRefs } from './refs.mjs';
import { parseCommands } from './shell-words.mjs';

const WORK_ORDER_PATTERN = /^WO-\d+$/;
const MAX_MESSAGE_BYTES = 1024 * 1024;
/** Words that may precede a command without changing what it runs. */
const PREFIXES = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time', 'command', 'exec', 'env', 'nohup']);
const GIT_VALUE_OPTIONS = new Set(['-c', '--namespace', '--exec-path', '--config-env']);
/** `git commit` short options that take a value, attached or as the next word; `u` and `S` only attached. */
const SHORT_VALUE = 'mFCct';
const SHORT_OPTIONAL = 'uS';
const LONG_VALUE = new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--trailer', '--template', '--author', '--date', '--cleanup', '--pathspec-from-file']);

const hasRefs = (message) => parseRefs(message).some((token) => WORK_ORDER_PATTERN.test(token));

/** The path `word` names from `dir`, or null when only the shell could tell. */
function resolvePath(dir, word) {
  if (dir === null || word === undefined || word.dynamic) return null;
  return resolve(dir, word.value.replace(/^~(?=\/|$)/, homedir()));
}

/** Splits a simple command into the `git commit` arguments and the directory they apply to, if it is one. */
function asCommit(words, cwd) {
  let i = 0;
  while (i < words.length && (PREFIXES.has(words[i].value) || /^[A-Za-z_]\w*=/.test(words[i].value))) i += 1;
  if (words[i]?.value.split('/').at(-1) !== 'git') return undefined;
  let dir = cwd;
  for (i += 1; i < words.length; i += 1) {
    const { value } = words[i];
    if (value === '-C') dir = resolvePath(dir, words[++i]);
    else if (value === '--work-tree') dir = resolvePath(dir, words[++i]);
    else if (value.startsWith('--work-tree=')) dir = resolvePath(dir, { ...words[i], value: value.slice(12) });
    else if (value === '--git-dir') (dir = null), (i += 1);
    else if (value.startsWith('--git-dir=')) dir = null;
    else if (GIT_VALUE_OPTIONS.has(value)) i += 1;
    else if (!value.startsWith('-')) break;
  }
  return words[i]?.value === 'commit' ? { dir, args: words.slice(i + 1) } : undefined;
}

function readOptions(args) {
  const options = { messages: [], trailers: [], flags: new Set() };
  const take = (name, value) => {
    if (name === 'm' || name === '--message') options.messages.push(value);
    else if (name === 'F' || name === '--file') options.file = value;
    else if (name === '--trailer') options.trailers.push(value);
    else if (['C', 'c', '--reuse-message', '--reedit-message', '--fixup', '--squash'].includes(name)) options.borrowed = true;
  };
  for (let i = 0; i < args.length && args[i].value !== '--'; i += 1) {
    const word = args[i];
    if (word.value.startsWith('--')) {
      const equals = word.value.indexOf('=');
      const name = equals === -1 ? word.value : word.value.slice(0, equals);
      if (equals !== -1) take(name, { ...word, value: word.value.slice(equals + 1) });
      else if (LONG_VALUE.has(name)) take(name, args[++i]);
      else options.flags.add(name);
    } else if (word.value.startsWith('-') && word.value.length > 1) {
      for (let j = 1; j < word.value.length; j += 1) {
        const letter = word.value[j];
        if (SHORT_OPTIONAL.includes(letter)) break;
        if (!SHORT_VALUE.includes(letter)) continue;
        const attached = word.value.slice(j + 1);
        take(letter, attached ? { ...word, value: attached } : args[++i]);
        break;
      }
    }
  }
  return options;
}

function headMessage(dir) {
  const { GIT_DIR, GIT_WORK_TREE, ...env } = process.env;
  return execFileSync('git', ['--no-replace-objects', 'log', '-1', '--no-show-signature', '--format=%B'], { cwd: dir, env, encoding: 'utf8', stdio: 'pipe', timeout: 5000 });
}

/** The message in a `-F` file, or null when it cannot be known before the command runs. */
function fileMessage(path, commit, commands) {
  const touched = commands.some((command) => command !== commit && [...command.words, ...command.redirects].some((word) => resolvePath(commit.dir, word) === path));
  if (touched) return null;
  try {
    const stats = statSync(path);
    return stats.isFile() && stats.size <= MAX_MESSAGE_BYTES ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
}

/** `'ok'`, `'missing'` or `'unknown'`: whether the commit's message will carry a `Refs: WO-<n>` line. */
function judge(commit, commands) {
  const options = readOptions(commit.args);
  if (options.flags.has('--dry-run')) return 'ok';
  if (options.trailers.some((trailer) => trailer && /^refs\s*[:=]\s*WO-\d+/i.test(trailer.value))) return 'ok';
  const verdict = (message, dynamic) => {
    if (hasRefs(message)) return 'ok';
    return dynamic ? 'unknown' : 'missing';
  };
  if (options.messages.length > 0) {
    const words = options.messages.filter(Boolean);
    return verdict(words.map((word) => word.value).join('\n\n'), words.some((word) => word.dynamic));
  }
  if (options.file) {
    if (options.file.value === '-') {
      return typeof commit.stdin === 'object' ? verdict(commit.stdin.value, commit.stdin.dynamic) : 'unknown';
    }
    const path = resolvePath(commit.dir, options.file);
    const message = path === null ? null : fileMessage(path, commit, commands);
    return message === null ? 'unknown' : verdict(message, false);
  }
  if (!options.borrowed && options.flags.has('--amend') && options.flags.has('--no-edit') && commit.dir !== null) {
    try {
      return verdict(headMessage(commit.dir), false);
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

/**
 * One `{ dir, verdict }` per `git commit` in `source`, run from `cwd`; `dir` is null when the repository cannot
 * be known. Throws when the command line cannot be split.
 */
export function inspectCommits(source, cwd) {
  const nodes = parseCommands(source);
  const commands = [];
  const outer = [];
  let dir = cwd;
  for (const node of nodes) {
    if (node.type === 'open') outer.push(dir);
    else if (node.type === 'close') dir = outer.length > 0 ? outer.pop() : dir;
    else {
      const [name, ...operands] = node.words;
      const target = operands.find((word) => word.value === '-' || !word.value.startsWith('-'));
      if (name?.value === 'cd') dir = target === undefined ? homedir() : target.value === '-' ? null : resolvePath(dir, target);
      else if (name?.value === 'pushd' || name?.value === 'popd') dir = null;
      commands.push({ ...node, ...(asCommit(node.words, dir) ?? { dir, args: undefined }) });
    }
  }
  return commands.filter((command) => command.args !== undefined).map((commit) => ({ dir: commit.dir, verdict: judge(commit, commands) }));
}
