# Contributing

Bug reports and ideas are welcome in [issues](https://github.com/oviswang/a2a/issues), in English or Chinese. Never put real customer material, tokens or personal data in one. Report security problems [privately](SECURITY.md).

A correction to a translation is a good first contribution, above all from a native speaker: none has read them yet. For the website edit one file in `site/locales/` and run `make site`. For the pages of the service edit one file in `apps/service/texts/` and run `node scripts/texts.ts <tag>`. Texts that somebody agrees to are read back before the language is marked as checked again, see `scripts/texts.ts`.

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

## Questions for every flow

Ask them before you build something that a person or their agent goes through, and again when it works. In 2026-12 somebody had prepared two texts, agreed to one, and believed that both were sent. No test had asked.

1. **What if there are three of them?** Count the pages and clicks for two and for ten.
2. **What if only a part is done?** Can the person see what is left, and can the agent?
3. **What if the person leaves for an hour, or for a night?** What is lost then, and who tells them?
4. **What if the tab or the link is lost?** Where do they find it again?
5. **What if they think it is done and it is not?** What does the page say, and what does the agent answer when they say "I did it"?
6. **What if they say no?** Does anybody ask them again?
7. **What if they are alone in the organization?** When can they really use the result?
8. **What does the agent know?** Which call that changes nothing tells it how things stand?
9. **Does every sentence it is told to follow work when it is followed literally?** Take each refusal and each `next`, and do exactly that.
10. **What have we not measured?** Write it into [reports/decision.md](reports/decision.md) with how it will be measured. "Not measured" alone is no answer.

Tests answer 1 to 9 for our side: let the scripted person wait, stop halfway and refuse, not only agree at once. What an agent makes of it is tried with made-up conversations, see the group `several` in [the probe](scripts/trigger-probe/README.md).

Settings are explained in [`.env.example`](.env.example). How the team deals with what people tell it about the service is in [docs/feedback-week.md](docs/feedback-week.md) (Chinese). Never put such a text into code, a test, a commit or an issue: invent an example of your own.

## One thing on every page

Whoever opens a page of the service has to see at once what is to be settled there and what to press. `tests/integration/one-thing.test.ts` opens every page and checks what a program can see of it; the rest is up to you.

1. The heading, or the line below it, names the task. The second page of a step says what it checks: "Please check: remove a member".
2. Green is for what to do now, for the name and for the mark of what is chosen. At most one filled button for each step, and never a green link. Where two answers are equally right, both are plain, and nothing is green before one is chosen.
3. What takes something away for good is never green, not even as the last button. The safe way back stands beside it.
4. One question, then only the fields that its answer needs. Everything rarer is folded below, and no page loses a function by that.
5. The last page says what happened, and then either that nothing more is to do or, in green, what comes next. It says neither unless it is true.
6. A page that says what went wrong has a way on.
7. A text that a person has to take elsewhere is a `copyable` (`apps/service/pages/copyable.ts`): one press copies it, and without the script a press on the text still marks all of it.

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
| `ONLY=de,ar SHOTS=<folder> node --test 'tests/clients/service-languages-*.test.ts'` | Open every page of the service on a small phone in these languages, or in all without `ONLY`, and keep pictures of the main ones. Part of all tests |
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
