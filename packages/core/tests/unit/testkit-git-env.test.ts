import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { git, gitInit, makeTmpDir, removeDir } from '@prdm/testkit';

// WO-859: git exports GIT_DIR and friends to hooks run from a linked worktree, and they win over `cwd`.
describe('testkit git helpers ignore an inherited repository location', () => {
  let decoy = '';
  let target = '';
  const decoyConfig = (): string => readFileSync(join(decoy, '.git', 'config'), 'utf8');

  beforeEach(() => {
    decoy = makeTmpDir('prdm-decoy-');
    target = makeTmpDir('prdm-target-');
    gitInit(decoy);
    gitInit(target);
    vi.stubEnv('GIT_DIR', join(decoy, '.git'));
    vi.stubEnv('GIT_WORK_TREE', decoy);
    vi.stubEnv('GIT_COMMON_DIR', join(decoy, '.git'));
    vi.stubEnv('GIT_INDEX_FILE', join(decoy, '.git', 'index'));
    vi.stubEnv('GIT_CONFIG', join(decoy, '.git', 'config'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    removeDir(decoy);
    removeDir(target);
  });

  test('git() writes the config of the given root, never the one GIT_DIR points at', () => {
    const before = decoyConfig();
    git(target, 'config', 'core.hooksPath', '.husky');
    expect(decoyConfig()).toBe(before);
    expect(readFileSync(join(target, '.git', 'config'), 'utf8')).toContain('hooksPath = .husky');
  });

  test('gitInit() creates the repository in the given root', () => {
    const fresh = makeTmpDir('prdm-fresh-');
    try {
      gitInit(fresh);
      expect(readFileSync(join(fresh, '.git', 'HEAD'), 'utf8')).toContain('refs/heads/main');
    } finally {
      removeDir(fresh);
    }
  });
});
