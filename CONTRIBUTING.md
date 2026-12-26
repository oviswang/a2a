# Contributing

Bug reports and ideas are welcome in [issues](https://github.com/oviswang/a2a/issues), in English or Chinese. Never put real customer material, tokens or personal data in one. Report security problems [privately](SECURITY.md).

A correction to a translation is a good first contribution: edit one file in `site/locales/` and run `make site`.

Read [the architecture and its rules](docs/ARCHITECTURE.md) before changing code. A change to behavior comes with a test that fails without it. Contributions are accepted under the [Apache License 2.0](LICENSE).

## Where things are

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

Settings are explained in [`.env.example`](.env.example).

## Commands

| Command | What it does |
|---|---|
| `make dev` | Start the local service |
| `make migrate`, `make seed-demo` | Upgrade the database, add the demo organization |
| `make test` | Types, dependency check and all tests |
| `make test-isolation`, `make test-clients` | Only isolation and permissions, only agent connections |
| `make acceptance` | Run the acceptance cases one by one and add the result to `reports/`. With `node scripts/acceptance.ts --out <folder>` the report goes there and nothing in the repository changes |
| `make evidence-levels` | Work out again how far each client and case is proven, after a new record in `reports/real-runs/` |
| `make verify-export` | Check a sample export with two independent programs |
| `make backup-demo`, `make rollback-demo` | Rehearse restore and rollback on a temporary database |
| `make load-test` | Measure one local instance held to the size of the hosted one, about 20 minutes, needs Linux and root |
| `node scripts/companion-texts.ts` | Write the rule for agents into the Companion's texts again, after a change to it in `apps/service/mcp.ts` |
| `node scripts/helper-probe.ts` | Try the helper program for agents that cannot sign in by themselves, before the website names a new version of it. Downloads it, needs `lsof` |
| `make site` | Build the website into `dist/site` |

Tests also need `python3`, and Playwright with Chromium for the website: `npm install --no-save playwright@1.63.0 && npx playwright install chromium`. To leave out the website pages on purpose, set `SKIP_BROWSER=1`; skipped tests never count as passed.

Every push runs all of this on GitHub ([checks.yml](.github/workflows/checks.yml)), on two versions of Node. The acceptance report of a run is its artifact `acceptance-node-…`, with the commit, the hash of the lock file and all versions.

To check and unpack an export while offline:

```bash
node tools/verify-export.mjs <package.zip> <organization id> --receipt <package digest>
node tools/restore-export.mjs <package.zip> <organization id> <new folder> --receipt <package digest>
```

## The retired game

The multiplayer game that used to live here was retired. Its last version is commit `e34cf03`. The site must keep serving `public/sw.js` at `/sw.js`: it clears the old game out of returning visitors' browsers.
