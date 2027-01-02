# prdmanager

**Code is no longer the bottleneck. Deciding what to build is.**

prdmanager is an AI-first SDLC: the business takes control of the product, and agents build it with the reason in front of them.

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSING.md)
![Status: Beta](https://img.shields.io/badge/status-beta-orange.svg)
[![Release](https://img.shields.io/github/v/release/centurionhq/prdmanager)](https://github.com/centurionhq/prdmanager/releases)
[![Good first issues](https://img.shields.io/github/issues/centurionhq/prdmanager/good%20first%20issue)](https://github.com/centurionhq/prdmanager/contribute)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-centurionhq-prdmanager-4fc80cf2/badge.svg)](https://www.tensorblock.co/mcp/servers/github-centurionhq-prdmanager-4fc80cf2)


A self-hosted **product graph for AI-assisted development**: business case, requirements, architecture, work orders and code, linked together and served to Claude Code (or any MCP client) over MCP.

[Why](#agile-was-built-for-another-world) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Connect Claude Code](#connect-claude-code) · [Contribute](#contributing)

![Overview: each initiative and the station it is at](docs/images/overview.png)

<sub>Screenshots use fictional demo data.</sub>

> **prdmanager is in Beta.** Try it, break it and [tell us what you find](https://github.com/centurionhq/prdmanager/issues).

## Agile was built for another world

Sprints, story points and backlog grooming were designed around one constraint: writing software was slow and expensive. Agents removed it. Our take: Agile and Lean, as we practice them today, are done.

What did not get any easier is knowing **what** to build, **why** it matters and **how** it should work. That is where human judgment belongs now.

## Past vibe coding

Vibe coding gets you a demo in an afternoon. Then the product grows: nobody remembers why a rule exists, the docs contradict the code, and every new prompt is a guess on top of the last one. Speed without direction does not scale.

prdmanager is the method we are building to grow fast **and** make sense:

| Step | People decide | AI does the heavy lifting |
|---|---|---|
| **1. Business case** | Is this worth doing? What would success look like? | Drafts the problem, impact, metric and cost from your idea |
| **2. Product requirements** | What is in, what is out | Writes and refines them with you in a chat |
| **3. Design** | How it should look and feel | Proposes screens you review and approve |
| **4. Architecture** | Which trade-offs to accept | Turns the design into a task list |
| **5. Build** | What ships | Agents implement each work order and trace it to its commit |

The business gets its hands on the product again: whoever owns the problem can define it, see it designed and follow it down to the commit, without translating it through five meetings.

It is built for teams that have to move fast and still answer for what they ship, from a two-person startup to a bank: self-hosted, with roles, approval gates and a trail from every commit back to the decision behind it.

### See the product before it is built

Designs live next to the requirement they illustrate. People review and approve the screens, and agents build from the approved version.

![Checkout screens designed for a product requirement](docs/images/design.png)

## One picture for every team

Order for a whole company, not just for one developer and one agent:

- **Know who is working on what, as they work.** Every person and agent claims their work order on the platform before starting, so the whole company sees who is on which task without a status meeting.
- **No two on the same task.** A claimed work order cannot be claimed again.
- **Shared intent.** Product, design and engineering edit the same documents together, live, and follow the same chain from business case to commit.
- **Changes surface.** When code and its documents drift apart, the report says so before the next team builds on a stale assumption.

## The problem it solves

Agents write code fast. The reasons behind that code live somewhere else: a doc nobody updated, a chat thread, a ticket that says "fix checkout". So the agent guesses, and weeks later nobody can answer:

- Why does this code exist, and who asked for it?
- Which requirement and which design decision does it follow?
- Is that document still true?
- What did the agent actually deliver, and in which commit?

prdmanager turns those answers into data with rules, instead of habits people are expected to keep.

## What it is for

| Goal | How |
|---|---|
| **Nothing gets built without a reason** | A business case needs evidence and a requirement needs a business case before either is published. |
| **The agent works with context, not guesses** | It claims a work order and receives the requirement, the architecture, the approved screens and the files it governs. |
| **Every change is traceable** | Commits on governed code carry `Refs: WO-n`, and a work order is only completed with its commit. |
| **Documents do not rot in silence** | When code and its design drift apart, it shows up in a report. |
| **Decisions stay accountable** | Publishing needs the admin role. Cancelling work requires a name and a reason. |

## How it works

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

1. **Capture** an idea or a piece of feedback.
2. **Justify** it with a business case: problem, expected impact, success metric, cost.
3. **Specify and design** it. Publishing the design turns its task list into work orders.
4. **Build.** The agent claims a work order, reads its context and commits with `Refs: WO-n`.
5. **Close** it with that commit. The chain from business case to code stays queryable.

With the Claude Code plugin, step 4 is one sentence:

```text
> Implement WO-12
```

The plugin ships three skills (`new-initiative`, `implement-wo`, `close-wo`) and hooks that check the `Refs:` trailer on commits and the commit before a work order is closed.

> **Status: Beta.** Under active development: expect rough edges and breaking changes. The web app is available in English, Spanish and Chinese; the plugin's skills and the MCP server instructions are still in Spanish.

## Features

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

- [Detailed guide](docs/guide.md) ([Spanish](docs/guide.es.md)): lifecycle rules, CLI, CI, tests and environment variables.
- [Operations](docs/model/node-removal.md) (Spanish): running as systemd units, deploying and rolling back.

## Contributing

Issues and pull requests are welcome. Good places to start:

- [Chat labels for two design tools](https://github.com/centurionhq/prdmanager/issues/165)
- [Mermaid diagrams in the document view](https://github.com/centurionhq/prdmanager/issues/167)

Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and [SECURITY.md](SECURITY.md) before reporting a vulnerability.

If you think software should be directed by product judgment and built by agents, **star the repository**: it helps others find the method.

## Contributors

Thanks to the people who help build prdmanager:

- [Dansaem Song](https://github.com/Song-d-s): English translation of the detailed guide.

## License

[Apache 2.0](LICENSE), except `ee/` and `enterprise/` folders, which are reserved. Third-party content keeps its own licenses. Details in [LICENSING.md](LICENSING.md).
