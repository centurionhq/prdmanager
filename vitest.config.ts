import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { dbWorkersForInvocation, unitWorkerCount } from './scripts/test-workers-lib.mjs';

// Worker counts are set per project: a root `fileParallelism: false` would pin every project to one.
const unitWorkers = unitWorkerCount(process.env, availableParallelism());
// 1 unless this run is `db` alone and there is a database per worker (scripts/test-workers-lib.mjs).
const dbWorkers = dbWorkersForInvocation(process.argv, process.env);

export default defineConfig({
  resolve: {
    // SDD-008 §"Editor": Yjs is notoriously broken by even two "equivalent" copies of its own module ever
    // loading side-by-side (its own instanceof-based struct/type checks silently stop matching) — the
    // same reason ADR-006 requires `resolve.dedupe: ['yjs']` in packages/app's own vite.config.ts for the
    // browser build. Vitest resolves modules through Vite's own graph too (not plain Node `require`), so
    // the same defense-in-depth applies here for every package that imports yjs directly (collab, server,
    // app, and this config's own two-`HocuspocusProvider` tests, WO-159/166).
    dedupe: ['yjs'],
    alias: {
      // Subpath aliases MUST be listed before their bare-package alias below: vite's resolver does a prefix
      // match in declaration order, so `@prdm/core` (a prefix of `@prdm/core/domain`) would otherwise win first
      // and resolve `@prdm/core/domain` to the wrong file entirely (WO-129/SDD-007).
      '@prdm/core/domain': resolve(import.meta.dirname, 'packages/core/src/domain/index.ts'),
      '@prdm/mcp/fence': resolve(import.meta.dirname, 'packages/mcp/src/fence.ts'),
      '@prdm/mcp/lib': resolve(import.meta.dirname, 'packages/mcp/src/lib.ts'),
      '@prdm/core': resolve(import.meta.dirname, 'packages/core/src/index.ts'),
      '@prdm/contracts': resolve(import.meta.dirname, 'packages/contracts/src/index.ts'),
      '@prdm/collab': resolve(import.meta.dirname, 'packages/collab/src/index.ts'),
      '@prdm/design-content': resolve(import.meta.dirname, 'packages/design-content/src/index.ts'),
      '@prdm/db': resolve(import.meta.dirname, 'packages/db/src/index.ts'),
      '@prdm/server': resolve(import.meta.dirname, 'packages/server/src/build-server.ts'),
      '@prdm/testkit': resolve(import.meta.dirname, 'packages/testkit/src/index.ts'),
    },
  },
  test: {
    // vitest 4 replaced `environmentMatchGlobs` with `projects`. PRD-008 §4.1 / SDD-016 split them by whether a
    // suite needs a database, not just by environment: `unit-node` and `unit-jsdom` must pass with Docker down
    // (`npm run test:unit`, the only suites CI runs), `db` holds everything that talks to FalkorDB/Postgres
    // (`npm run test:db`, run locally by the pre-push hook). Classification is by directory only, so a new test
    // lands on the right side by where it's created. Playwright specs use *.spec.ts and never match any project.
    // WO-859: tests run from a git hook inherit GIT_DIR and friends; every project drops them before it spawns git.
    setupFiles: ['packages/testkit/src/scrub-git-env.ts'],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit-node',
          include: ['packages/*/tests/unit/**/*.test.ts', 'packages/*/tests/client/**/*.test.ts', 'packages/app/tests/collab/**/*.test.ts'],
          env: { PRDM_TEST_NO_DB: '1' },
          maxWorkers: unitWorkers,
        },
      },
      {
        extends: true,
        test: {
          name: 'unit-jsdom',
          environment: 'jsdom',
          include: ['packages/*/tests/client/**/*.test.tsx'],
          env: { PRDM_TEST_NO_DB: '1' },
          // Testing Library's cleanup() doesn't auto-run under Vitest (only under a Jest-like global test
          // framework), so it's wired in explicitly here; see packages/web/tests/client/setup.ts.
          setupFiles: ['packages/web/tests/client/setup.ts'],
          // Each file gets its own isolated worker, so cleanup() never has to reach across files.
          maxWorkers: unitWorkers,
        },
      },
      {
        extends: true,
        test: {
          name: 'db',
          include: ['packages/*/tests/{integration,e2e,collab,isolation,learning}/**/*.test.ts'],
          exclude: ['packages/app/tests/collab/**'],
          // Every file wipes the databases it uses: one file at a time per database.
          setupFiles: dbWorkers > 1 ? ['packages/testkit/src/worker-db.setup.ts'] : [],
          maxWorkers: dbWorkers,
          // Runs after the unit projects, never alongside them.
          sequence: { groupOrder: 1 },
        },
      },
    ],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.{ts,tsx}'],
      exclude: ['packages/cli/src/index.ts', 'packages/mcp/src/server.ts', 'packages/web/src/server.ts', 'packages/web/src/client/**', 'packages/app/src/**', 'packages/ui/src/**'],
      reporter: ['text-summary', 'text'],
      thresholds: { lines: 80, functions: 80, statements: 80, branches: 70 },
    },
  },
});
