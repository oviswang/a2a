# Value trial

Compares a real general agent without anything (A), with a shared folder (B) and with A2A.FUN (C) on the same everyday tasks. Made-up organization and work, no real person. The plan: `reports/r5.0/EXPERIMENT_PLAN.md`.

It starts the real `claude` program with a real model, so **it uses the allowance of the account that is signed in**. `--limit-usd` stops starting new runs once the usage, as the program reports it, has reached that sum.

1. Somebody who has not seen the product writes a set: `assets.jsonl`, `tasks.jsonl`, `key.json`, and `asks.json` for judging questions. The types are in `run.ts`, `score.ts` and `asks.ts`. Freeze it before the first run.
2. `TEST_DATABASE_URL=… node scripts/value-trial/run.ts --set <set> --out <empty folder>`
3. `node scripts/value-trial/score.ts --set <set> --out <the same folder>` writes `RESULTS.csv` and `METRICS.json`. It does not write over earlier results; give `--to <another folder>`.

`run.ts` refuses to measure with uncommitted changes. `chains.ts` runs work that is handed from one person to the next.

`results.jsonl`, `runs/<run>/transcript.jsonl` and what was delivered are the evidence. Look through them before you share them.

Not shown by this: another client than Claude Code, real people, and whether the gain holds for work that nobody made up.
