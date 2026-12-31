# prdmanager — detailed guide

A product graph that connects **Feature Tree** (MRD/PRD/FR), **Blueprints** (SDD/ADR), **Work Orders**, **Artifacts**, **Feedback**, and **code** as a multi-organization SaaS. AI assistants use it over MCP, the web app displays and edits it, and the server detects when documentation and code drift apart.

- **The server stores the documents** (Postgres); FalkorDB is the graph index and is rebuilt from there (`prdm-server graph-rebuild`).
- **The backend consists of two Rust binaries** (`prdm-server` and `prdm-collab`); Node remains for the web app, the CLI, the plugin, the RSI loop, and tests. See `docs/model/node-removal.md`.
- **This repository is linked to its own remote project** (see "Multi-organization SaaS"): it has no governance `docs/` folder.

## Stack

| Component | Technology |
|---|---|
| Server | Rust (axum, sqlx, yrs); version pinned in `rust-toolchain.toml` |
| App | React + Vite |
| CLI and tooling | Node 24 (`.nvmrc`), TypeScript, npm workspaces |
| Data | PostgreSQL and FalkorDB in Docker |
| Tests | cargo test, vitest, Playwright |

## Monorepo

| Path | Responsibility |
|---|---|
| `crates/server` | `prdm-server` (API, app, MCP, previews, jobs) and `prdm-collab` (collaborative documents) |
| `crates/{agent,design-html,export}` | Conversational agent, design HTML handling, and exports |
| `packages/app`, `packages/ui` | Web app |
| `packages/cli`, `plugins/` | `prdm` CLI and Claude Code plugin |
| `packages/core`, `packages/contracts`, `packages/collab` | Shared domain and contracts for the app and CLI |
| `packages/db/migrations` | Postgres migrations (compiled by the server) |
| `packages/e2e`, `packages/testkit` | Playwright flows and test helpers |

Root scripts: `npm run build`, `npm run typecheck`, `npm run dev`, `npm run prdm -- <cmd>`, `npm test`, `npm run test:e2e`, `npm run db:migrate`, `npm run graph:rebuild`, `npm run collab:owner`.

## Quick start

Requires Node 24 (with [nvm](https://github.com/nvm-sh/nvm): `nvm install`), Rust (`rustup`), and Docker.

```bash
npm run setup             # creates .env with its own secrets (does not overwrite an existing one)
docker compose up -d      # FalkorDB, Postgres, and Mailpit
npm ci && npm run build && npm run build --workspace=@prdm/app
npm run db:migrate        # the server does not migrate on startup
npm run dev               # prdm-collab, prdm-server (:4601), and Vite (:5173); one Ctrl-C stops all
```

The first superadmin is created with `npm run bootstrap` (asks for a code from an authenticator app). Open the app at `http://127.0.0.1:4601`; signing in on the Vite server (`:5173`) is rejected. Installing the server as systemd units, deploying, and rolling back: `docs/model/node-removal.md`.

## Deterministic Lifecycle

The engine blocks progress if invariants are not satisfied at each stage. State machine:

| Stage | Artifact(s) | Invariant | Error without |
|---|---|---|---|
| **1. Ingestion** | `FB` (Feedback), `ART` (Artifact) | FB: `informs` pointing to a feature OR `root: true`; ART: `provides_context_for` pointing to a feature OR `root: true` | `lifecycle_violation` issue |
| **2. Definition** | `MRD`, `PRD`, `FR` | Zod validation + at least one `[:JUSTIFIED_BY]` relation to FB/ART | `lifecycle_violation` issue |
| **3. Design** | `SDD`, `ADR` | non-empty `impacts_paths` + `## Tareas` section with at least one checkbox | `lifecycle_violation` issue |
| **4. Planning** | `WO` (Work Order) | Generated when publishing the design (or via `generate_work_orders`), always starts as `pending` | — |
| **5. Execution** | Code commits | A commit touching governed code requires a `Refs: WO-xxx` trailer pointing to a `pending`/`in_progress`/`out_of_sync` WO in this project whose blueprint covers at least one touched path | `commit-msg` hook rejects the commit |
| **6. Closure** | Feature + Blueprints | Closing the feature from the app: all blueprints implemented (`done`), 0 drift in the project, architect sign-off | `get_closure_readiness` lists pending checks |

All lifecycle issues (stages 1–3) share the same `kind: lifecycle_violation`; there are no separate codes per individual rule.

### Closing a Work Order

A Work Order ends in one of two ways, declared by the agent or the user via MCP:

- **Complete** (`complete_work_order`): requires declaring the commit SHA of the work. There is no completion without a commit, and it does not wait for CI.
- **Cancel** (`archive_work_order`): requires a category and a reason.

| Category | When |
|---|---|
| `resuelto_sin_commit` | Already resolved and there is no dedicated commit to declare |
| `descartada` | Decided not to do it |
| `duplicada` | Another Work Order covers the same work |

Cancellation exists so a resolved Work Order does not stay open just because its commit is unknown.

## Commit Policy (Refs)

### `commit-msg` Git Hook

Installed by `prdm hooks install` in the directory returned by `git rev-parse --git-path hooks` (respects `core.hooksPath`, worktrees, and husky; does not depend on any custom environment variable). Validates the `Refs: WO-xxx` trailer:

- Applies only to commits that touch **governed code** (files listed in `impacts_paths` of active blueprints)
- Required trailer: `Refs: WO-NNN` (where the WO is in `pending`, `in_progress`, or `out_of_sync` state)
- The WO must have a blueprint whose `impacts_paths` covers at least one of the touched files
- Bypass: `PRDM_SKIP_HOOKS=1 git commit` (disables hooks for a single commit)

### CI Validation

```bash
# Validate a commit message (used by the hook)
npm run prdm -- check commit-msg <message-file>

# Validate all commits in a range (for CI/PR)
npm run prdm -- check commits --range origin/main..HEAD
```

Enforces the commit policy without requiring FalkorDB. Based on:
- Commit diff (including deletions, `--no-renames`)
- `governs`/`impacts_paths` at HEAD and index
- Project's `enforce_refs` and `enforce_refs_since`
- Grandfathered: list of exemptions

## Document Model

| Type | Graph label | Frontmatter → Relation |
|---|---|---|
| `MRD`, `PRD`, `FR` | `:Feature` | `implements`, `evolves_from` → `EVOLVES_FROM`; `justified_by`, inlinks `informs`/`provides_context_for` → `JUSTIFIED_BY` |
| `SDD`, `ADR` | `:Blueprint` | `architects` → `ARCHITECTS`; `impacts_paths` → `(:CodeRef)-[:GOVERNED_BY]->` |
| `WO` | `:WorkOrder` | `implements` → `IMPLEMENTS`; `assigned_to: agent:x` → `ASSIGNED_TO` |
| `ART` | `:Artifact` | `provides_context_for` → `PROVIDES_CONTEXT_FOR`; `inlinks` (invert) |
| `FB` | `:Feedback` | `informs` → `INFORMS` |
| Commit | `:Commit` | `Refs: WO-012` → `RESOLVES` |

## CLI

The CLI works against a remote project: `login`, `logout`, `link <org>/<project> --server <url> [--import] [--mcp]`, `mcp-proxy`, `sync [--check] [--json]`, `sync ack <ID|all> --reason <reason>`, `hooks install [--force]`, `check commit-msg <file>`, `check commits --range <a..b>`. Run it with `npm run prdm -- <cmd>` or, after building, `node packages/cli/dist/index.js <cmd>`. Documentation, Work Orders, and feedback are managed from the app or over MCP.

## The server

`npm run dev` starts `prdm-collab`, `prdm-server`, and Vite from source (`scripts/dev.mjs`), using the configuration in `.env`.

### Sharing the server on your tailnet (SDD-136)

`prdm-server expose-tailnet` publishes the local server (`127.0.0.1:4601`, unit `prdm-server.service`) to your tailnet over HTTPS via `tailscale serve`. It never uses `funnel`, so it is not exposed to the public internet. One-time prerequisites: enable MagicDNS and HTTPS Certificates in the Tailscale console, and run `sudo tailscale set --operator=$USER`.

```bash
target/release/prdm-server expose-tailnet --dry-run   # show the plan without changing anything
target/release/prdm-server expose-tailnet             # publish, restart, and verify
target/release/prdm-server expose-tailnet --revert    # restore the previous configuration
```

It also publishes design previews (`127.0.0.1:4602`) on port `8443`: a separate origin with no session (ADR-013). It updates `PRDM_PUBLIC_URL`, `PRDM_TRUSTED_ORIGINS`, `PRDM_PREVIEW_URL`, and `PRDM_TRUST_PROXY` in `.env`; the previous lines are saved in `~/.local/state/prdmanager/tailnet-expose.json` for `--revert`, and if verification fails it reverts automatically. From then on, web login only works through the tailnet URL; the CLI and token-authenticated MCP continue working against `http://127.0.0.1:4601`.

### Installing the Claude Code plugin (SDD-134)

This is the way to connect a repository: you do not need to clone this repo, the `prdm` CLI, or any npm package. The server publishes the plugin at `/plugins/centurion.git` (read-only, only what is committed under `plugins/`). The **Construir** screen in the web app (`/o/<org>/p/<project>/construir/developer`) shows these same steps with the URL and project pre-filled.

Requirements on the developer's machine: Claude Code, git, Node, and network access to the server. The URL must be `https` (such as the tailnet URL), except for `localhost`, `127.0.0.1`, or `[::1]`.

1. In the web app, create a personal token with `mcp:read` and `mcp:write` permissions.
2. Install:

   ```bash
   claude plugin marketplace add <server>/plugins/centurion.git
   claude plugin install centurion@centurion
   ```

3. Set the token, which is the only value you configure (the server URL is already pre-configured). Inside Claude Code, run `/plugin configure centurion@centurion` and paste it into «Token personal». Or from bash/zsh, run the line below, paste the token (hidden), and press Enter:

   ```bash
   read -rs CENTURION_TOKEN && printf '{"token":"%s"}' "$CENTURION_TOKEN" | claude plugin configure centurion@centurion --values-stdin; unset CENTURION_TOKEN
   ```

   Do not pass it with `--config token=…`: it would stay in your shell history.

   After saving it, restart Claude Code so the plugin picks it up.
4. Open Claude Code in a repository with `.prdm.yaml` at its root: that is where the project comes from. The **Construir** screen provides the contents if it is missing.

Every commit must include `Refs: WO-<number>`. The plugin only checks `git commit` commands executed by Claude Code (if it cannot read the message, it warns without blocking): commits written by hand bypass it, so you need to add the line yourself.

The plugin does not auto-update. When it changes (the server rebuilds it on startup), run the following and restart Claude Code:

```bash
claude plugin marketplace update centurion && claude plugin update centurion@centurion
```

### Designs for implementers (SDD-168)

The design for a PRD or FR reaches the person implementing it at the exact version that was approved:

- **What gets approved.** Publishing an MRD, BC, PRD, or FR pins the revision of each associated design and the tokens it was rendered with. Later edits do not alter what was approved; anyone with publish permissions approves the new version. Anything published before this change shows as «sin versión aprobada» ("no approved version").
- **How it arrives.** `get_work_order_context` appends an index of the designs in the work order's lineage: screens, section, approved version, design system, and how to read them. Screens are read with `get_design`, `read_design_file`, and `read_design_system` by revision, and `diff_design` shows what changed afterwards. An `mcp:read` token from anyone who can view the project is enough, including the developer role.
- **In tasks.** An SDD or ADR references the screen for each UI task as `Pantalla: <design>/<path>`, and the work order displays it first.

The `implement-wo` and `close-wo` skills ask to read the design before implementing and compare afterwards. To roll out a new plugin version: commit under `plugins/`, restart the server, and on each machine run `claude plugin marketplace update centurion && claude plugin update centurion@centurion` and restart Claude Code. The MCP server instructions carry the main rule even if the plugin is outdated.

## Multi-organization SaaS: remote MCP and CI-verified sync (SDD-010)

For organizations running prdm as a multi-tenant SaaS, developers work with **remotely linked** repositories: documentation and the `Refs:` policy live on the server, not in the repo. The CLI forwards to the code assistant via a local MCP proxy, and the CI workflow attests the code state using a signed GitHub Actions OIDC token without storing long-lived secrets accessible from every branch.

> **This repository itself runs in remote mode** since it was migrated (organization `centurionhq`, project `prdmanager` on its own SaaS instance): it no longer has `docs/`, and `.prdm.yaml` points to that server. The server runs locally on the development machine (`http://127.0.0.1:4601`) and is not exposed to the internet (at most to the tailnet; see "Sharing the server on your tailnet"). Because of that, the GitHub Actions CI workflow cannot reach it: this repo has no `sync-check` job and does not report from CI (there is no local fallback).

### Login and linking

First, authenticate against your prdm server with your personal token:

```bash
prdm login --server https://your-org.prdm.example
# Prompts for the token silently; saves it in $XDG_CONFIG_HOME/prdm/credentials.json (mode 0600)
```

Next, link the repo to a remote project:

```bash
prdm link acme/widgets --server https://your-org.prdm.example --mcp
# Writes version: 2 in .prdm.yaml with the remote section (server/org/project)
# Stores the linked graphProjectId locally (never in the repo) to detect an edited .prdm.yaml
# Adds the prdm mcp-proxy stdio entry to .mcp.json
```

Your `.prdm.yaml` looks like this:

```yaml
version: 2
project:
  id: prj_...
  name: widgets
remote:
  server: https://your-org.prdm.example
  org: acme
  project: widgets
  offline_policy: warn  # or 'block' if you require network access for every commit
```

`.prdm/remote/` (the cache of governance documents from the server) is added to `.gitignore`.

### Using with a code assistant

After `prdm link --mcp`, your `.mcp.json` includes (only if a `prdm` command is on `PATH`; otherwise the repo is still linked, `.mcp.json` is left untouched, and the CLI explains how to install the Centurion plugin with `claude plugin marketplace add <server>/plugins/centurion.git`):

```json
{
  "prdm-remote": {
    "type": "stdio",
    "command": "prdm",
    "args": ["mcp-proxy"]
  }
}
```

This entry is **safe to commit** — it contains no secrets. `prdm mcp-proxy` resolves the server, project, and token at runtime from your local login and this exact repo's `.prdm.yaml`, and forwards each request from your code assistant over Streamable HTTP. It refuses to run if invoked from inside a `node_modules` directory (it never trusts a binary that the repo itself could control), and aborts without sending anything if `.prdm.yaml` does not match what you linked (different server or project).

### CI workflow: GitHub Actions with OIDC

CI in remote mode does not run FalkorDB: it reports the code state to the server, and the server computes drift. A GitHub Actions OIDC token proves the report truly came from your repo, on the default branch, from a real push.

Example `.github/workflows/prdm-sync.yml`:

```yaml
name: prdm-remote-sync

on:
  push:
    branches: [main]  # Only the default branch can become the official baseline

permissions:
  contents: read
  id-token: write  # Required to request the OIDC token from GitHub

jobs:
  sync-check:
    runs-on: ubuntu-latest
    environment: prdm-ci  # Protected GitHub Environment: only the default branch can access these secrets
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc

      - run: npm ci
      - run: npm run build
      - run: npm run typecheck
      - run: npm test

      # In CI, PRDM_TOKEN is mandatory (never read from the local credentials file, which does not
      # exist on a clean runner) and PRDM_SERVER must match remote.server in .prdm.yaml.
      - run: node packages/cli/dist/index.js sync --check
        env:
          PRDM_SERVER: ${{ secrets.PRDM_SERVER }}
          PRDM_TOKEN: ${{ secrets.PRDM_TOKEN }}
```

**Key points:**
- `permissions: id-token: write` allows the job to request the GitHub Actions OIDC token.
- `environment: prdm-ci` (or whatever name you choose) is a [GitHub Environment](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment) with protection rules — ensuring `PRDM_SERVER`/`PRDM_TOKEN` are only visible to jobs running on the default branch, never to a PR from a fork.
- `PRDM_SERVER` and `PRDM_TOKEN` are mandatory in CI: if either is missing, `prdm sync` aborts with a clear error instead of guessing or falling back to a local file.
- Never use `pull_request_target` for this job: it would give code from a fork access to these protected secrets.
- The OIDC token is attached to the report automatically; the server verifies its signature against GitHub's real JWKS.

### Git hooks: commit message validation

Developers enable the `commit-msg` hook:

```bash
prdm hooks install
```

The hook validates the `Refs: WO-xxx` trailer on commits that touch governed code, using the server's policy cache. On a machine where the `prdm` CLI cannot run (not installed, missing `node_modules`), the hook only warns (`prdm: CLI not available`) and lets the commit pass; hooks installed with an older version are updated by re-running `prdm hooks install`. If the cache is older than 10 minutes, it attempts a quick refetch before evaluating; if offline, it falls back to `offline_policy` in `.prdm.yaml`:

```yaml
remote:
  offline_policy: warn  # 'warn' = allow commit with a warning; 'block' = block it
```

### Importing an existing prdm repo

To adopt remote mode in a repo that already has `.prdm.yaml` and local documents:

```bash
# The target remote project must be empty
prdm link acme/widgets --server https://your-org.prdm.example --import
# Reads and validates docs/, .prdm.yaml, and .prdm/baseline.json locally
# Uploads everything to the server preserving IDs, statuses, and Work Orders
# The imported baseline is marked "not verified by CI" until the first real OIDC report
```

The one-time import requires:
- the target remote project to be empty;
- project administrator permission;
- the document set to pass the same validation the server runs on receipt.

Once imported, the first push to the default branch with a configured CI workflow promotes that baseline to "verified".

## Tests

```bash
# Ephemeral test DBs (falkordb-test 127.0.0.1:6380, postgres-test 127.0.0.1:5433) and parallel worker databases
npm run test:services

# Everything: without DB (unit-node/unit-jsdom) + with DB (db) -- see "Tests and CI" below
# for directory classification and what runs at each local/CI stage.
npm test

# Coverage (80% threshold), runs across all three suites -- requires test:services running
npm run coverage
```

### Parallel runs

There is a single set of test services: `falkordb-test` (`127.0.0.1:6380`) and `postgres-test`. Each worker writes its graphs in its own namespace and, to run in parallel, uses its own Postgres database `<name>_w<n>`, created by `npm run test:services`. Without those databases, tests run serially — always all of them.

| Variable | Effect | Default |
|---|---|---|
| `PRDM_TEST_DB_WORKERS` | Databases to create and worker cap (`1` = serial, max 8) | cores − 2, max 6 |
| `PRDM_TEST_UNIT_WORKERS` | Workers for `unit-node`/`unit-jsdom` | cores − 2, max 6; `1` in CI |

`PRDM_TEST_DB_WORKERS` may be set in `.env`; `PRDM_TEST_UNIT_WORKERS` only in the environment.

E2E (`npm run test:e2e`, `packages/e2e`) builds the binaries and runs against `prdm-server` and `prdm-collab` with a fake model; it requires the built web app. It uses at most 4 workers. `npm run coverage` (and any `vitest` invocation that is not strictly `--project db`) runs DB tests serially, because non-DB and DB workers would otherwise share databases.

The two test containers are shared across all checkouts and stay running permanently (`restart: unless-stopped`): nothing stops them automatically or spawns extra instances, and `npm run test:db` and e2e clean up their graphs when finished. Test Postgres runs in memory: after rebooting the machine, `npm run test:services` recreates the per-worker databases (without them, tests run serially). `test:services` never recreates a running container. Postgres databases are shared across checkouts: two simultaneous DB test runs will collide.

Integration tests never touch development databases (the helper rejects the run if the port matches).

Rust tests that require a database are marked `#[ignore]` and run with `node scripts/run-rust-db-tests.mjs`.

## Tests and CI

PRD-008 splits the suite into non-DB tests and DB tests, and moves almost all FalkorDB/Postgres validation from GitHub Actions to the developer's machine in two tiers (`pre-commit`/`pre-push`). `vitest.config.ts` classifies each file by directory rather than a path list in `package.json` (see the `unit-node`, `unit-jsdom`, and `db` projects).

| Stage | What runs | DB |
|---|---|---|
| **pre-commit** | In parallel: `npm run typecheck` and `vitest related --run` over staged files (`unit-node`/`unit-jsdom` projects). DB tests do not run here, even those related to the change: pre-push runs them | **No** |
| **pre-push** | `npm run build` and only tests related to what the branch changed since `origin/main` (unit, DB; schema tests in `packages/testkit` if migrations or services changed; Rust DB tests for what changed). E2E is run manually when finishing a body of work (`npm run test:e2e`); `PRDM_PUSH_FULL=1 git push` runs everything | Yes, related tests |
| **CI (GitHub Actions)** | only `npm audit` and `cargo audit` | **No** |

Commands:

```bash
# Tests without DB (Docker off; this is all that runs in CI-equivalent mode)
npm run test:unit

# Tests with DB (FalkorDB + test Postgres)
npm run test:db

# Starts falkordb-test (6380), postgres-test (5433), and creates parallel worker databases
npm run test:services

# Verifies both test DBs are up and responding (used by pre-push)
npm run test:services:check

# Installs the versioned pre-commit/pre-push hooks from scripts/hooks/ into .git/hooks/
# (does not touch commit-msg or post-commit; if core.hooksPath points elsewhere it installs
# nothing, exits with an error, and prints the command to fix it; without --fix it never changes git config)
npm run hooks:install

# If core.hooksPath is repo-local and points to a directory that does not exist in any worktree
# (e.g. leftover from a removed husky), removes it and then installs. Does not touch global,
# system, worktree, or included config, nor a hooksPath whose directory exists (active husky)
npm run hooks:install -- --fix
```

How to bypass the hooks: `PRDM_SKIP_HOOKS=1` (the same variable respected by `commit-msg`) before the command, or `git commit --no-verify` / `git push --no-verify`.

> **Skipping pre-push leaves your change with no DB validation at all.** Since PRD-008, CI no longer starts the graph database or Postgres: the only safety net against regressions that only appear against real databases is the local pre-push hook (which only runs tests related to the change; `PRDM_PUSH_FULL=1 git push` runs everything). Using `--no-verify`, `PRDM_SKIP_HOOKS=1`, or a clone without `hooks:install` can land changes on `main` without running a single test against a database.

**Where a new test goes.** Classification is by directory (see `vitest.config.ts` at the root for the exact patterns):
- Without DB (`test:unit`, `unit-node`/`unit-jsdom` projects): `scripts/tests/**/*.test.ts`, `packages/*/tests/unit/**/*.test.ts`, `packages/*/tests/client/**/*.{test.ts,test.tsx}`, and `packages/app/tests/collab/**/*.test.ts`.
- With DB (`test:db`, `db` project): `packages/*/tests/{integration,e2e,collab,isolation,learning}/**/*.test.ts` (except `packages/app/tests/collab`, which runs without a DB).
- Playwright (`*.spec.ts`) does not match any Vitest project; it runs separately: manually, or with `PRDM_PUSH_FULL=1 git push`.

If a test that opens FalkorDB or Postgres is misplaced under `tests/unit`, the guardrail in `packages/testkit` (`testFalkorConfig` in `db.ts`, `openTestPg` in `pg.ts`) catches it: when `PRDM_TEST_NO_DB=1` (set automatically by the `unit-node`/`unit-jsdom` projects), those helpers throw an explicit error instead of trying to connect, stating that the test uses a DB and must move to an integration directory. `npm run check:test-projects` complements this by verifying that every test file belongs to exactly one Vitest project (neither zero nor two) — it runs inside pre-push.

## Security

- **Access:** Postgres with row level security and an unprivileged role; sessions and personal or CI tokens with scoped permissions
- **FalkorDB:** Cypher is always parameterized; password required; one graph per project
- **Designs:** HTML sanitized and served from a separate origin, without a session and with CSP (ADR-013)
- **Files in the CLI:** `packages/core/src/util/safe-fs.ts` validates realpath and rejects symlinks that escape the repo
- **Commits:** the `commit-msg` hook blocks if `Refs: WO-xxx` is missing on governed code; bypass with `PRDM_SKIP_HOOKS=1`

## Environment Variables

Server variables are documented in `.env.example`. CLI variables: `PRDM_ROOT` (forces the project root), `PRDM_TOKEN` and `PRDM_SERVER` (CI), `PRDM_BIN` (`prdm` binary for hooks), and `PRDM_SKIP_HOOKS=1` (skip hooks).
