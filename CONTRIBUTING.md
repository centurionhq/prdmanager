# Contributing

## Setup

Follow the quick start in the [README](README.md), then install the git hooks:

```bash
npm run hooks:install
npm run test:services     # throwaway FalkorDB and Postgres for tests
```

## Before opening a pull request

- Write the test first, then the code.
- `npm run typecheck` and `npm run test:unit` pass.
- Database tests for what you changed pass (`npm run test:db`; for Rust, `node scripts/run-rust-db-tests.mjs`).
- Do not skip the git hooks: CI only audits dependencies, so they are the real quality gate.

## Commits and pull requests

- Conventional commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`, `perf:`, `ci:`).
- Write pull requests in English.
- Commits that touch governed code need a `Refs: WO-n` trailer. External contributors cannot create work orders: say so in the pull request and a maintainer will add it.
- Contributions are licensed under Apache 2.0, see [LICENSING.md](LICENSING.md).
