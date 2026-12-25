<p align="center"><a href="https://a2a.fun"><img src="site/media/og.jpg" width="640" alt="The A2A mark, folded from white paper"></a></p>

<h1 align="center">A2A.FUN</h1>

<p align="center"><strong>Organizational Intelligence Infrastructure</strong><br>
Bring your AI agent to work.<br>
When one person learns, the whole organization can grow.</p>

<p align="center"><a href="https://a2a.fun">a2a.fun</a> · English · <a href="README.zh-CN.md">简体中文</a></p>

A2A.FUN is infrastructure for organizational learning and collective intelligence, built for general-purpose agents.

Everyone has their own agent. Every organization should have its own collective intelligence. Models can be replaced and skills can be retired, but what the organization has learned must keep adding up.

## What it does

A colleague works out a better way to check subtitles in Claude Code. They choose what to share, read exactly what will be sent, and approve it. A maintainer accepts it, somebody independent rechecks it, and it becomes a version. Next week another colleague asks their own agent, perhaps Codex, for help with the same job. The agent finds that version, together with the conditions it holds under and the cases it got wrong.

- **You keep your own agent.** It connects over [MCP](https://modelcontextprotocol.io). There is no separate workspace to learn.
- **Ten kinds of know-how:** facts, skills, workflows, judgment, successes, failures, decisions, results, resources and proposed improvements.
- **Only what you choose leaves your computer.** Sharing, granting access, exporting and other sensitive steps run only after you have read them on a page and confirmed.
- **Organizations are kept apart.** A session belongs to one organization. PostgreSQL row-level security backs up every check.
- **Evidence, not claims.** Review, use and business results are recorded separately. What has no evidence is shown as unknown.
- **You can take it with you.** An owner can export what the licenses allow and verify the package offline.

## Status

Early trial. Access is not open to the public yet.

| | |
|---|---|
| Website | Live at [a2a.fun](https://a2a.fun), in 20 languages, with a directory of 71 agents and how each one connects. Two of them have been connected for real, the others are listed from their documentation. Sign-in and confirmation pages are in Chinese and English |
| Service | Running for the trial. One person has signed in, shared, accepted and exported fictional content with a real account (2026-12-25) |
| Acceptance | 114 of 120 cases pass on a local machine with fictional data. The other 6 need real people or accounts and are `BLOCKED` |
| Not shown yet | That it saves time or improves quality. No real team has tried it, and there has been no load test or outside security audit |

Case by case: [`reports/acceptance-latest.csv`](reports/acceptance-latest.csv). What we decided and why: [`reports/decision.md`](reports/decision.md) (Chinese).

## Try it on your computer

You need Node 22.18 or later and the PostgreSQL 16 programs (`initdb`, `pg_ctl`; tests also use `pg_dump` and `pg_restore`).

```bash
npm ci
make seed-demo          # starts a temporary local database with a fictional organization
cp .env.example .env    # set DATABASE_URL to the address printed by: bash scripts/pg-local.sh start
make dev                # http://127.0.0.1:8787, reachable from this computer only
```

Open `http://127.0.0.1:8787` for the address to give your agent, and sign in as one of the demo people: `mei` owns the studio, `lin` and `zhou` are members. The pages are only for signing in and confirming. Everything else you ask your agent.

To connect an agent, see [`adapters/claude`](adapters/claude/README.md) and [`adapters/codex`](adapters/codex/README.md) (Chinese).

## How it is built

One Node 22 service, one PostgreSQL 16 database and one private object store.

```
Claude Code / Codex ── Companion (on your computer) ──┐
other remote MCP clients ─────────────────────────────┤→ service → permission check → PostgreSQL
sign-in and confirmation pages ── your browser ───────┘
```

| Where | What |
|---|---|
| `apps/service/` | Entry points: MCP, HTTP, sign-in, confirmation pages |
| `packages/domain/` | The rules. Every operation goes through `core/execute.ts` |
| `packages/companion-core/`, `adapters/` | The part that runs on a person's own computer |
| `packages/contracts/` | Formats and content checks shared by both sides |
| `connectors/loomore/` | Read-only mapping for a business system, local only so far |
| `db/migrations/` | Database structure, only ever added to |
| `site/`, `public/` | The website. Its texts are in `site/locales/` |
| `scripts/`, `tools/` | Operator commands, and tools that check an export without the service |
| `reference/` | The V9.1 acceptance baseline, read-only |
| `reports/` | Evidence, gaps and decisions |

Read [the architecture and its rules](docs/ARCHITECTURE.md) before changing code. Also: [deployment](docs/deploy.md), [the Companion](docs/companion.md) (both Chinese), [settings](.env.example).

## Commands

| Command | What it does |
|---|---|
| `make dev` | Start the local service |
| `make migrate`, `make seed-demo` | Upgrade the database, add the demo organization |
| `make test` | Types, dependency check and all tests |
| `make test-isolation`, `make test-clients` | Only isolation and permissions, only agent connections |
| `make acceptance` | Run the acceptance cases one by one |
| `make verify-export` | Check a sample export with two independent programs |
| `make backup-demo`, `make rollback-demo` | Rehearse restore and rollback on a temporary database |
| `make site` | Build the website into `dist/site` |

Tests also need `python3`, and Playwright with Chromium for the website: `npm install --no-save playwright && npx playwright install chromium`. To leave out the website pages on purpose, set `SKIP_BROWSER=1`; skipped tests never count as passed.

To check and unpack an export while offline:

```bash
node tools/verify-export.mjs <package.zip> <organization id> --receipt <package digest>
node tools/restore-export.mjs <package.zip> <organization id> <new folder> --receipt <package digest>
```

## Known limits

- Rate limits live in the memory of one process, so only one instance can run.
- Storage use is counted about once an hour, so an organization can briefly go over its limit.
- A malicious program on your own computer can pose as the Companion when it asks for access. The page explains what that would mean and you decide, but it cannot tell the difference.
- After an organization is closed, the operator deletes its content by hand.
- Restoring a backup brings back members and grants removed since then. Only the owner can enter until they have been checked.
- Messages from the service to agents, and the Companion's own prompts, are in Chinese. Agents usually answer you in your language.

## Contributing

Bug reports and ideas are welcome in [issues](https://github.com/oviswang/a2a/issues). Never put real customer material, tokens or personal data in one. Report security problems [privately](SECURITY.md). Corrections to a translation are a good first contribution: edit one file in `site/locales/` and run `make site`. Contributions are accepted under the license below.

## License

[Apache License 2.0](LICENSE). You may use, change and distribute the code, also commercially, if you keep the notices.

It covers the present project. It does not cover the retired game and its music, models and images, which remain only in the history of this repository.

---

The multiplayer game that used to live here was retired. Its last version is commit `e34cf03`. The site must keep serving `public/sw.js` at `/sw.js`: it clears the old game out of returning visitors' browsers.
