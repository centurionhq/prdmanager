import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { describe, expect, test } from 'vitest';
import { findChromiumInstallDir, hasGatewaySuites, isSkipped, planPush, runStages } from '../../../../scripts/hooks/pre-push-lib.mjs';

// WO-409 / PRD-008 §4.4 (SDD-017 §4.4): `scripts/hooks/pre-push` itself runs a real build + test:db + a
// real Playwright e2e run, far too expensive to exercise end to end here. These tests instead cover the
// three pieces of *observable behavior* `pre-push-lib.mjs` is responsible for -- stage order / first-
// failure cutoff, per-stage duration logging, PRDM_SKIP_HOOKS detection, and Chromium-install detection
// -- against fakes/stand-ins, never the real npm/playwright commands.

const NODE = process.execPath;

function fakeClock(startMs = 0, stepMs = 1000) {
  let now = startMs;
  return () => {
    const current = now;
    now += stepMs;
    return current;
  };
}

/** A stage whose `run()` spawns a trivial `node -e` process and reports its real exit code. */
function subprocessStage(name: string, exitCode: number) {
  return {
    name,
    run: () => {
      const result = spawnSync(NODE, ['-e', `process.exit(${exitCode});`]);
      return { success: result.status === 0, exitCode: result.status ?? 1 };
    },
  };
}

describe('isSkipped', () => {
  test('is true only when PRDM_SKIP_HOOKS is exactly "1"', () => {
    expect(isSkipped({ PRDM_SKIP_HOOKS: '1' })).toBe(true);
    expect(isSkipped({ PRDM_SKIP_HOOKS: 'true' })).toBe(false);
    expect(isSkipped({})).toBe(false);
  });
});

describe('runStages', () => {
  test('runs every stage in order and reports success when all pass', async () => {
    const order: string[] = [];
    const logs: string[] = [];
    const stages = ['a', 'b', 'c'].map((name) => ({
      name,
      run: () => {
        order.push(name);
        return { success: true };
      },
    }));

    const result = await runStages(stages, { now: fakeClock(), log: (line: string) => logs.push(line) });

    expect(order).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({ success: true, failedStage: null, exitCode: 0 });
    expect(logs).toEqual(['a: 1.0s', 'b: 1.0s', 'c: 1.0s']);
  });

  test('stops at the first failure and never runs the remaining stages', async () => {
    const order: string[] = [];
    const errors: string[] = [];
    const stages = [
      { name: 'build', run: () => (order.push('build'), { success: true }) },
      { name: 'test:unit', run: () => (order.push('test:unit'), { success: false, exitCode: 2, message: 'unit tests failed' }) },
      { name: 'test:db', run: () => (order.push('test:db'), { success: true }) },
    ];

    const result = await runStages(stages, { now: fakeClock(), logError: (line: string) => errors.push(line) });

    expect(order).toEqual(['build', 'test:unit']);
    expect(result).toEqual({ success: false, failedStage: 'test:unit', exitCode: 2 });
    expect(errors).toEqual(['test:unit: 1.0s (FAILED)', 'unit tests failed']);
  });

  test('defaults a failing stage with no exitCode to 1', async () => {
    const result = await runStages([{ name: 'e2e', run: () => ({ success: false }) }], { now: fakeClock() });
    expect(result.exitCode).toBe(1);
  });

  test('treats a thrown error from stage.run() as a failure carrying its message', async () => {
    const errors: string[] = [];
    const stages = [
      {
        name: 'flaky',
        run: () => {
          throw new Error('spawn ENOENT');
        },
      },
    ];

    const result = await runStages(stages, { now: fakeClock(), logError: (line: string) => errors.push(line) });

    expect(result).toEqual({ success: false, failedStage: 'flaky', exitCode: 1 });
    expect(errors).toEqual(['flaky: 1.0s (FAILED)', 'spawn ENOENT']);
  });

  test('measures real wall-clock stages with actual subprocesses (no fake clock)', async () => {
    const result = await runStages([subprocessStage('ok', 0), subprocessStage('boom', 7)]);
    expect(result).toEqual({ success: false, failedStage: 'boom', exitCode: 7 });
  });
});

describe('findChromiumInstallDir', () => {
  test('returns null when the Playwright browsers cache does not exist', () => {
    const dir = findChromiumInstallDir({ env: {}, homedir: () => '/home/nobody', existsSync: () => false, readdirSync: () => [] });
    expect(dir).toBeNull();
  });

  test('returns null when the cache exists but has no chromium-* entry', () => {
    const dir = findChromiumInstallDir({
      env: {},
      homedir: () => '/home/nobody',
      existsSync: () => true,
      readdirSync: () => ['firefox-1234', 'webkit-5678'],
    });
    expect(dir).toBeNull();
  });

  test('returns the matched chromium-* directory when present', () => {
    const dir = findChromiumInstallDir({
      env: {},
      homedir: () => '/home/nobody',
      existsSync: () => true,
      readdirSync: () => ['firefox-1234', 'chromium-1234'],
    });
    expect(dir).toBe('/home/nobody/.cache/ms-playwright/chromium-1234');
  });

  test('honors PLAYWRIGHT_BROWSERS_PATH when set', () => {
    let seenPath: string | undefined;
    const dir = findChromiumInstallDir({
      env: { PLAYWRIGHT_BROWSERS_PATH: '/custom/browsers' },
      homedir: () => '/home/nobody',
      existsSync: (p: string) => {
        seenPath = p;
        return true;
      },
      readdirSync: () => ['chromium-9999'],
    });
    expect(seenPath).toBe('/custom/browsers');
    expect(dir).toBe('/custom/browsers/chromium-9999');
  });
});

test('the real PLAYWRIGHT_BROWSERS_PATH default matches this machine (sanity check)', () => {
  // Not a fake: exercises the real fs/os defaults against whatever this dev machine actually has
  // installed, mirroring how packages/testkit's own guardrails sanity-check real environment state.
  const dir = findChromiumInstallDir();
  if (dir !== null) {
    expect(dir).toContain('chromium-');
  }
  // Also asserts process.env is read by default without needing an explicit env override.
  expect(isSkipped(process.env)).toBe(process.env.PRDM_SKIP_HOOKS === '1');
});

describe('planPush', () => {
  test('runs only what the change calls for, and no e2e', () => {
    expect(planPush(['docs/a.md'], {})).toEqual({ full: false, unit: false, db: false, schema: false, gateway: false, rust: [], testProjects: false });
    expect(planPush(['packages/db/src/pool.ts'], {})).toMatchObject({ unit: true, db: true, gateway: false, full: false });
    expect(planPush(['crates/server/src/lib.rs'], {})).toMatchObject({ unit: false, db: false, gateway: true });
  });

  // Vitest's `--changed` follows imports only: nothing imports a migration or the Postgres init script.
  test('runs the database package suites when the schema or the test services change', () => {
    for (const file of ['packages/db/migrations/0099_x.sql', 'docker/postgres/init/01-roles.sh', 'docker-compose.yml']) {
      expect(planPush([file], {}).schema, file).toBe(true);
    }
  });

  test('runs everything when asked, or when the change cannot be known', () => {
    expect(planPush(['docs/a.md'], { PRDM_PUSH_FULL: '1' }).full).toBe(true);
    expect(planPush(null, {}).full).toBe(true);
  });
});

describe('the Rust stages', () => {
  test('run the tests of the parts that changed, and all of them for what is shared', () => {
    expect(planPush(['crates/server/src/quotas/mod.rs', 'crates/server/tests/store.rs'], {}).rust).toEqual(['quotas', 'store']);
    expect(planPush(['crates/export/src/deck.rs'], {}).rust).toEqual(['exports']);
    expect(planPush(['crates/server/Dockerfile', 'crates/server/deploy/cutover.sh'], {}).rust).toEqual([]);
    for (const file of ['crates/server/src/api.rs', 'crates/server/src/store/mod.rs', 'Cargo.lock', 'packages/db/migrations/0114_x.sql']) {
      expect(planPush([file], {}).rust, file).toBe('all');
    }
  });

  test('need no parity suite once packages/server is gone', () => {
    expect(hasGatewaySuites('/repo', { existsSync: () => false })).toBe(false);
    expect(hasGatewaySuites('/repo', { existsSync: () => true, readdirSync: () => ['gateway-auth.test.ts'] })).toBe(true);
  });
});
