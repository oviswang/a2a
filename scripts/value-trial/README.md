# Value trial

Compares a real general agent without anything (A), with a shared folder (B) and with A2A.FUN (C) on the same everyday tasks. Made-up organization and work, no real person. The plan: `reports/r5.0/EXPERIMENT_PLAN.md`.

It starts the real `claude` program with a real model, so **it uses the allowance of the account that is signed in**. `--limit-usd` stops starting new runs once the usage, as the program reports it, has reached that sum.

1. Somebody who has not seen the product writes a set: `assets.jsonl`, `tasks.jsonl`, `key.json`, and `asks.json` for judging questions. The types are in `run.ts`, `score.ts` and `asks.ts`. Freeze it before the first run.
2. `TEST_DATABASE_URL=… node scripts/value-trial/run.ts --set <set> --out <empty folder>`
3. `node scripts/value-trial/score.ts --set <set> --out <the same folder>` writes `RESULTS.csv` and `METRICS.json`. It does not write over earlier results; give `--to <another folder>`.

What the counts mean:

- A call is `ok`, an `error`, `missing` (no answer) or `unknown` (an answer whose form cannot be told). Only `ok` counts for anything.
- *Shown*: the name stood in a list. *Found*: it came by itself, as a card, a hit or a file name. *Read*: the answer to that very call holds the version that was asked for. *Body seen*: its text was in it. *All needed read*, *reported* and *delivered right* are columns of their own.
- Without a text, an answer counts as read only in the exact short form `{ref, usable: true}`. Any other word in it could be the one that says that the text was left out.
- A line of `ask.md` may hold several questions. A part that asks nothing is no question: it is not counted, not repeated and no interruption.
- A question is *repeated* if the same person had already answered the same decision of the same matter, under the same condition, in an earlier round. `…_as_first_counted` is how R5.0 counted.
- What is asked beside the decision, such as the wording when the time is what has to be decided, does not stand for the decision. It is a question of its own and counts as repeated only in the same words.
- `disputed` names what deserves a second look: a count that is not as the first one, and a decision that is missed only because the words seem to ask for something beside it. Whoever takes it is not told the group and writes `rechecked.json` beside `results.jsonl`: `[{ "run": "r001", "metric": "repeated_questions", "value": 0, "by": "…", "why": "…" }]`. It fills the columns `…_rechecked` and changes no count. Without it they stay `unknown`.

What the count of repeated questions cannot tell, because it goes by words:

- **Two decisions that `asks.json` files under one matter are one to it.** A new question about such a wide matter then counts as repeated. Whoever writes the set should file each decision as a matter of its own.
- Whether two names are one person. It knows only the same name, and "you", "本人" and "负责人" for the person who gave the work. Another name counts as another person.
- A decision or a condition said in words that the patterns do not know.

The scripted person gives one answer to a line. Only when two matters that are known are asked in it does each get its own.

`compare.ts` names every value that another scorer changed on the same records.

`run.ts` refuses to measure with uncommitted changes. `chains.ts` runs work that is handed from one person to the next.

`results.jsonl`, `runs/<run>/transcript.jsonl` and what was delivered are the evidence. Look through them before you share them.

Not shown by this: another client than Claude Code, real people, and whether the gain holds for work that nobody made up.
