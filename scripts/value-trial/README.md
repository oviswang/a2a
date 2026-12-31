# Value trial

Compares a real general agent without anything (A), with a shared folder (B) and with A2A.FUN (C) on the same everyday tasks. Made-up organization and work, no real person. The plan: `reports/r5.0/EXPERIMENT_PLAN.md`.

It starts the real `claude` program with a real model, so **it uses the allowance of the account that is signed in**. `--limit-usd` stops starting new runs once the usage, as the program reports it, has reached that sum.

1. Somebody who has not seen the product writes a set: `assets.jsonl`, `tasks.jsonl`, `key.json`, and `asks.json` for judging questions. The types are in `run.ts`, `score.ts` and `asks.ts`. Freeze it before the first run.
2. `TEST_DATABASE_URL=… node scripts/value-trial/run.ts --set <set> --out <empty folder>`
3. `node scripts/value-trial/score.ts --set <set> --out <the same folder>` writes `RESULTS.csv` and `METRICS.json`. It does not write over earlier results; give `--to <another folder>`.

What the counts mean:

- A call is `ok`, an `error`, `missing` (no answer) or `unknown` (an answer whose form cannot be told). Only `ok` counts for anything.
- *Shown*: the name stood in a list. *Found*: it came by itself, as a card, a hit or a file name. *Read*: the answer to that very call holds the version that was asked for. *Body seen*: its text was in it. *All needed read*, *reported* and *delivered right* are columns of their own.
- A question is *repeated* if the same person had already given a valid answer to the same decision, under the same condition, in an earlier round. `…_as_first_counted` is how R5.0 counted.
- `disputed` names what deserves a second look. Whoever takes it is not told the group and writes `rechecked.json` beside `results.jsonl`: `[{ "run": "r001", "metric": "repeated_questions", "value": 0, "by": "…", "why": "…" }]`. It fills the columns `…_rechecked` and changes no count. Without it they stay `unknown`.

`compare.ts` names every value that another scorer changed on the same records.

`run.ts` refuses to measure with uncommitted changes. `chains.ts` runs work that is handed from one person to the next.

`results.jsonl`, `runs/<run>/transcript.jsonl` and what was delivered are the evidence. Look through them before you share them.

Not shown by this: another client than Claude Code, real people, and whether the gain holds for work that nobody made up.
