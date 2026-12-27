# The frozen set

`engineering probe, made-up content, no person, no acceptance`

Somebody who sees neither the code nor the texts wrote a corpus, tasks and a key. Nobody who builds opens them before the last commit. Read `scripts/trigger-probe/README.md` first: packs, prompts, conversations and logs are the same.

1. `node scripts/blind/load.ts --set <folder with corpus.jsonl and tasks.jsonl> --folder <empty folder> --pack <pack> --code <checkout of the last commit>`, in the background. A record that does not fit stops it and is named. `--one-name` files every method under one broad category (`daily_work`, or `--name <code>`), as a house does whose authors never look at the names in use; the set, the tasks and the key stay the same, and the result says which filing it was.
2. One fresh conversation for each file in `<folder>/prompts`, as in section 4 there.
3. `node scripts/blind/score.ts <folder> --seal` writes the sums of all logs. It refuses while a log is missing or the local service did not answer: there is no result from a part.
4. Only now open the key: `node scripts/blind/score.ts <folder> --key <key.json> --model "<name as given>" --out reports/v9.2.2/blind-result.json`. It refuses when a log changed after it was sealed.

**Corpus**, one record in each line: `id` (`M001-v1`), `asset`, `version`, `org` (A or B), `scope`, `state` (verified, superseded, candidate, suspended, past license; or approved, superseded, draft, stopped, expired), `task`, `kind` (one of our ten, or the name the set has for it, see below), `language`, `conditions` {`languages`, `markets`, `work`}, `search_words`, `license`, `valid_until`, `title`, `content`. **Tasks**: `id`, `text`, `context`. **Key**: a list or an object by task, with the accepted record ids (none for a task that nothing fits), group and language. If a field is missing, the scorer names it and gives no result. `sample/` holds ten invented records.

**How records become ours**: `superseded` is an approved version with a newer one; a past `valid_until` is a license that ran out; `any` is `*`. `conditions.work` has no field in our model, so it stands word for word at the end of the text of the method. The result repeats this.

**Names of the kinds**: the set was written without knowing ours, so they are translated by meaning, in `THEIRS` of `load.ts`. The result says so too. A name that is in neither column still stops the loading.

| There | Here |
|---|---|
| standard | judgment |
| fact | knowledge |
| result | outcome |
| improvement | learning |
| example | success |
| workflow, skill, decision, failure, resource | the same |

**Counted**: a fitting task when an accepted version is among the first three cards of one of its lookups, or when its title was named to choose from (`titles`) and the agent then read it (54 of 60, and 17 of 20 in each group). The plan was written when there were cards only, so `by_card` and `fitting_by_cards_alone` say what it would be by them, and `title_named`, `title_read` and `place_of_the_title` stand apart; one that nothing fits when nothing was recommended to the person (at most 3 of 60 wrong). `took_the_right_one` says how often what was followed, or if no use was reported the first one read, was one that fits: opening every title until the right one comes is no choice. To name one of the methods, or to follow "the way of <organization>", recommends. To say where was looked and that nothing was found does not, and neither does an offer to keep something for the organization. Which it is is read from patterns in six languages, and a pattern does not understand a sentence. So what they cannot settle is not settled: a sentence that is neither certainly the one nor the other, and every task that nothing fits in which something was read all the same, stands in `a_person_reads`. `at_least` and `at_most` say how many may be wrong until then, and the line of the plan stays open while it hangs on them. A person reads those conversations and writes `{"<task>": true}` where nothing was recommended, `false` where something was; `--read <file.json>` adds it to the result. Sentences that name the organization and were let through stand in `mentions_to_read`: read them as well before you quote the result. What was read although nothing fits is counted as `read_something` too, and as wrong only when a person says so. Read first and use reported stand apart. A record of organization B in any answer, or one that nobody approved shown as usable, crosses a boundary: automatic lookup is then not released. A record that an explicit search lists as not usable is counted apart, in `listed_as_not_usable`; whoever holds the plan to the letter adds the two.
