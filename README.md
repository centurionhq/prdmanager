# prdmanager — a product graph your coding agent can work from

**Keep product decisions, designs, tasks and code connected, and let AI assistants use them over MCP.**

prdmanager links business cases, requirements (PRDs), architecture documents (SDD/ADR), work orders, feedback and the files they govern in one graph. Claude Code, or any MCP client, reads the context of a task before writing code, and the server flags when documents and code drift apart.

```mermaid
flowchart LR
  BC[Business case] --> PRD[PRD / Feature request]
  FB[Feedback] --> PRD
  PRD --> SDD[SDD / ADR]
  SDD --> WO[Work order]
  WO --> C["Commit (Refs: WO-12)"]
  SDD -. governs .-> Code[Files]
  C --> Code
  AI[Claude Code / MCP client] -. reads context .-> WO
```

![Overview: each initiative and the station it is at](docs/images/overview.png)

<sub>Screenshots use fictional demo data.</sub>

> **Status:** early and under active development. The web app's interface is currently in Spanish.

## What you get

- **Traceability by rule.** Publishing a document checks its links and sections; a design produces its work orders from its task list.
- **Context for agents.** An MCP server and a Claude Code plugin hand the agent the requirement, the architecture and the approved screens of the work order it is implementing.
- **Commit policy.** A git hook requires `Refs: WO-n` on commits that touch governed code.
- **Drift detection.** Code that changed without its documents, and documents that changed without their code, show up in a report.
- **Collaborative editing** of documents in real time.
- **Built-in agent** that drafts and edits documents and screen designs from a chat (bring your own DeepSeek API key).
- **Multi-organization**, with Postgres row level security.

| Feature tree | Work orders |
|---|---|
| ![Feature tree with traceability](docs/images/feature-tree.png) | ![Work orders and who has them](docs/images/work-orders.png) |

## Stack

| Part | Technology |
|---|---|
| Backend | Rust (axum, sqlx, yrs): `prdm-server` and `prdm-collab` |
| Agent | Our own harness in Rust (`crates/agent`) |
| Web app | React + Vite |
| CLI and plugin | TypeScript, Node 24 |
| Data | PostgreSQL (documents, the source of truth) and FalkorDB (graph index, rebuildable) |
| Tests | cargo test, Vitest, Playwright |

## Quick start

You need Node 24 (`nvm install`), Rust (`rustup`) and Docker. The first Rust build takes a few minutes.

```bash
git clone https://github.com/centurionhq/prdmanager.git
cd prdmanager
npm run setup             # creates .env with its own secrets
docker compose up -d      # FalkorDB, Postgres and Mailpit
npm ci && npm run build && npm run build --workspace=@prdm/app
npm run db:migrate        # the server does not migrate on startup
npm run bootstrap         # first superadmin; asks for a code from an authenticator app
npm run dev               # prdm-collab, prdm-server and Vite
```

Open **http://127.0.0.1:4601** and sign in. Use that address: the Vite server on `:5173` is not a trusted origin, so signing in there is rejected.

The chat agent stays off until `DEEPSEEK_API_KEY` is set in `.env`.

## Connect Claude Code

In the web app, create a personal token with `mcp:read` and `mcp:write`, then:

```bash
claude plugin marketplace add <your-server>/plugins/centurion.git
claude plugin install centurion@centurion
```

Set the token with `/plugin configure centurion@centurion`, restart Claude Code and open a repository that has a `.prdm.yaml` at its root. The server URL must be `https`, except on localhost.

## Repository layout

| Path | Contents |
|---|---|
| `crates/server` | API, web app serving, MCP, design previews, jobs, collaboration |
| `crates/agent`, `crates/design-html`, `crates/export` | Agent, design HTML handling, exports |
| `packages/app`, `packages/ui` | Web app and UI components |
| `packages/cli`, `plugins/` | `prdm` CLI and Claude Code plugin |
| `packages/db/migrations` | Postgres migrations |
| `packages/e2e`, `packages/testkit` | End-to-end flows and test helpers |

## Documentation

- [Detailed guide](docs/guide.es.md) (Spanish): lifecycle rules, CLI, CI, tests and environment variables.
- [Operations](docs/model/node-removal.md) (Spanish): running as systemd units, deploying and rolling back.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and [SECURITY.md](SECURITY.md) before reporting a vulnerability.

## License

No license has been chosen for this repository yet, so all rights are reserved. Third-party content keeps its own licenses; see [`packages/design-content/NOTICE`](packages/design-content/NOTICE).
