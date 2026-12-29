import { existsSync, promises as fs, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LOCK_PATH, withRepoLock } from '../../src/util/lock.js';
import { makeTmpDir, removeDir } from '@prdm/testkit';

let root = '';
afterEach(() => {
  vi.restoreAllMocks();
  if (root) removeDir(root);
});

const owner = (token: string, pid = process.pid) => {
  const now = new Date().toISOString();
  return JSON.stringify({ token, pid, host: hostname(), createdAt: now, heartbeatAt: now });
};

describe('withRepoLock: the holder releases while a waiter is judging it', () => {
  test('a lock that vanished mid-judgement is not broken: a new owner that arrives next is never moved aside', async () => {
    root = makeTmpDir();
    const lockAbs = join(root, LOCK_PATH);
    await withRepoLock(root, async () => undefined); // creates .prdm/
    writeFileSync(lockAbs, owner('first'));

    const rename = vi.spyOn(fs, 'rename');
    const realpath = fs.realpath.bind(fs);
    const stat = fs.stat.bind(fs);
    let released = false;
    let taken = false;
    // The first holder releases right before the waiter reads who owns the lock...
    vi.spyOn(fs, 'realpath').mockImplementation((async (path: string) => {
      if (path === lockAbs && !released) {
        released = true;
        await fs.rm(lockAbs);
      }
      return realpath(path);
    }) as typeof fs.realpath);
    // ...and a second one takes it right after the waiter saw there was no file.
    vi.spyOn(fs, 'stat').mockImplementation((async (path: string) => {
      try {
        return await stat(path);
      } catch (err) {
        if (path === lockAbs && released && !taken) {
          taken = true;
          writeFileSync(lockAbs, owner('second'));
        }
        throw err;
      }
    }) as typeof fs.stat);

    await expect(withRepoLock(root, async () => 'never', { timeoutMs: 300 })).rejects.toThrow(/another prdm process/);

    expect(taken).toBe(true);
    expect(rename.mock.calls.filter(([from]) => from === lockAbs)).toEqual([]);
    expect(JSON.parse(readFileSync(lockAbs, 'utf8')).token).toBe('second');
  });

  test('an owner that released and exited is not taken for a dead one: its successor is never moved aside', async () => {
    root = makeTmpDir();
    const lockAbs = join(root, LOCK_PATH);
    await withRepoLock(root, async () => undefined);
    const exitedPid = 2_147_483_000;
    writeFileSync(lockAbs, owner('exited', exitedPid));

    const rename = vi.spyOn(fs, 'rename');
    const kill = process.kill.bind(process);
    // Between reading the owner and probing its pid, it released, exited, and another process took the lock.
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid === exitedPid) writeFileSync(lockAbs, owner('successor'));
      return kill(pid, signal);
    });

    await expect(withRepoLock(root, async () => 'never', { timeoutMs: 300 })).rejects.toThrow(/another prdm process/);

    expect(rename.mock.calls.filter(([from]) => from === lockAbs)).toEqual([]);
    expect(existsSync(lockAbs)).toBe(true);
    expect(JSON.parse(readFileSync(lockAbs, 'utf8')).token).toBe('successor');
  });
});
