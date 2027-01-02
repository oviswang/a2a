# A2A.FUN architecture

One hosted service, one PostgreSQL database, one private object store. People keep working in
their own agent; the service only sees what they or an authorized business system sends.

```
any remote-MCP client (single-org connection) ────────────────────────────────┐
optional: A2A Companion in Claude Code / Codex (stdio bridge, session handle) ┤→ /mcp ─┐
HTTP adapters, business connectors ───────────────────────────────────────────┘  /v1  ─┤
trusted pages (login, consent, confirm) ── browser session ── core/trusted.ts          │
the person's own pages (/do) ───────────── browser session ── packages/domain/act.ts ──┤
                                                                                        ▼
                              core/execute.ts → packages/domain/ops/* → PostgreSQL (RLS)
```

## Rules every module follows

1. **One pipeline.** Transports only call `execute(env, principal, op, input, opts)`. It authorizes,
   validates, enforces idempotency, runs the handler and audits in one transaction.
2. **Org comes from the session, never from arguments.** `ctx.org` is resolved from a handle that the
   local adapter holds (`session` mode) or from the org picked on the consent page (`single_org`
   mode, `ctx.org.trusted === false`: no restricted content, no sensitive writes). Only a client whose
   every callback is loopback http may ask for `session` mode. That keeps hosted clients out; it does not
   stop a malicious program on the person's own machine from posing as the Companion. Clients register themselves
   and are public unless they ask for a secret (`client_secret_basic`, `client_secret_post`). PKCE is required either
   way, a secret brings no extra rights, and the database keeps only its hash.
3. **Row level security is the second check.** The runtime role is `a2a_app`. Still filter in SQL;
   filter by permission before ranking, counting or paging.
4. **`packages/domain/access.ts` answers "may they use this version now".** Do not re-implement it, do
   not cache it. Missing and hidden both throw `NOT_FOUND`.
5. **People approve, models request.** Operations with `confirm` run only after a person approves the
   exact digest on a trusted page. On a connection fixed to one organization (`single_org`) that page then runs the operation itself,
   once, through `execute` with the key `pageKey(id)`; the agent's repeat with `intent_id` gets the same answer. If it fails, the page says why.
   Where trying again may help, the approval stays usable until it expires or the person refuses after all; otherwise it ends there, and has to be prepared again. In sessions of the Companion the agent's repeat runs it, as before.
   `/confirm` has everything that waits for a person, from all their connections and organizations (`apps/service/pages/confirm.ts`): the texts of their own (`OWN_TEXTS`: shares,
   changes, questions) in full, folded, each with a tick of its own that carries its own digest, all in one form with one button, under a heading for each organization and connection; whatever else waits only as a link to its own
   page, so that nothing larger ever stands beside a tick. Every tick goes by itself through `agree`, which the single page uses too: one that fails holds back no other. There is no tick for all.
   A text of one's own waits for a day (`DAY`), at most `MOST_TEXTS` of them for one connection in one organization; everything else for `CONFIRM_TTL_MINUTES`. At the press the rights are asked again, under the lock:
   what they changed is not agreed to, and the person can only erase it. For a session of the Companion `Op.stillPossible` is asked before that, so that nobody reads "confirmed" for something that would be refused.
   A pause of new content is asked before that everywhere: it leaves the text as it is. What an agent of a Companion session has yet to hand in stands under its own heading, not counted as waiting, with a button to take the yes back.
   Such a text outlives the window that prepared it: `close_context` and `end_left_context` end every other confirmation, and any session of the same connection in the same organization can go on. Disconnecting, leaving and removal erase it.
   A new text of the same thing takes the place of the earlier one that was not handed in, also where the person had said yes to that (`Op.place`, `packages/domain/core/place.ts`): the same title and kind, another change of the same asset, the
   same words of a question, or the one named in `replaces_intent_id`, in all connections of the person in that organization. A yes to one of the same title and another kind ends too, one that only waits stays. Everything else is left alone, and so is what was handed in.
   The agent hears it in `notice`, the page says it above the text (`preview.replaces`), and the ids in `payload.took` lead from the old address to the new one. The very same text, agreed to already, opens nothing new
   and ends nothing but one that is named; what ended that way is noted beside it, also for the person. A changed text under a new title that names nothing cannot be told from a new one, and nothing is guessed: `agreed_not_submitted` lists for the agent,
   and the page of each text for the person, what was agreed to and is still to be handed in, because that goes out as it was.
   A preview that quotes an existing version waits no longer than the person may read that version. `cancelled` rows say why without a column more: `consumed_at` set, ended on purpose; equal to `expires_at`, ended by a change of rights or a new
   sign-in; null, out of time. `lapsed` reads the last two for a week: `/confirm`, `/do` and `attention` then say that something was not handed in, never what.
   `list_submissions` tells the connection that prepared something how it stands (`previews`). Nothing in `ops/` may import `core/trusted.ts`. `confirm` may return
   null when this input needs no approval; the handler then sees `ctx.confirmed === false` and decides again
   under its locks. Set `confirmSometimes: true` next to it (without it the call fails): clients show the person the text themselves
   unless a tool's `_meta['a2a/confirm']` is `always`. A stored preview is hidden once `orgs.rights_epoch`
   has moved past the one it was made under, and from everyone but owners while `access_paused` is on.
   Short texts such as feedback, a follow-up, a note on a check or a trial result have no page and no way back: the agent shows the exact words and sends them after a yes in the chat.
   The source of a page holds Chinese and English (`apps/service/words.ts`). The other 18 languages, all of them offered, stand in `apps/service/texts/<tag>.json`, read by `texts.ts`:
   the English is the key, a text that is missing is shown in English, and a language is offered only while its file is complete and checked (`node scripts/texts.ts <tag> checked`: somebody who had not seen the source read back every text on a page where people decide something, `AGREE` in `scripts/texts.ts`; the reasons of a refusal are not among them).
   A new text on a page therefore needs all 18 translations, or `tests/unit/texts.test.ts` fails. `tests/clients/service-languages.kit.ts` opens every page in every language on a small phone; a new page needs its place in `tests/integration/every-page.kit.ts`.
   The privacy policy, the terms, the A2A Companion, the operator's commands and `/do/team` are in Chinese and English only.
   `scripts/build-site.ts` reads the names of the service's buttons from the same files for every language that is offered, so a release of a language needs a new build of the website, after the service.
   The language is read when a page is drawn (`language.ts`), from the choice kept in a cookie, then the first 20 entries of `Accept-Language`. The style sheet has a hash of its content in its address (`STYLE` in `html.ts`).
   Translation happens only when a page is drawn:
   the stored preview and its digest never change, and text that a person wrote is shown exactly as written. A new
   operation title, preview key or fixed sentence needs its English there, or `service-language.test.ts` fails.
   Agents and programs always get English. `apps/service/answers.ts` translates where an answer leaves the service (MCP and `/v1`):
   the Chinese text in the code is the key, its English stands in `messages.ts`, and the fields that hold our own words are listed by path.
   Codes, stored previews and digests stay as they are. A new message needs its English there, and a new field of ours its path, or
   `tests/unit/messages.test.ts` or the check in `tests/english.ts`, which reads every answer in the integration tests, fails.
6. **Rights narrowing takes effect synchronously** (`rightsNarrowed(ctx, ...)`); lists of affected
   versions are rebuilt later by the worker.
7. **Versions are immutable.** Changes append. Three separate things: version status, per-environment
   adaptation state, and the default pointer. Of a whole table or long text that colleagues share, the version fixes title, purpose and rights, and only the codes of the work (`applicability.task_kinds`) may be set anew (`freeze_asset_body`); the text goes on under a change number (`asset_texts`), and each change is appended with who, when and which rows (`asset_text_changes`, `packages/domain/assets/documents.ts`, migration 061). What stood in those rows is forgotten after 90 days.
   An owner can erase all of it (`erase_document`, one press): `body` and every `rows` become null, the entry ends, and so does every open confirmation about it and every package it is in. Title, purpose, names and times stay, the codes of the work do not. Nothing else that was accepted can be erased.
   An export takes them as they are when it is made (`texts` in the manifest, each with its digest). Nobody was asked whether one may leave (`export_allowed` stays false), so the owner's press on the export is that yes, where the license allows it (`MAY_LEAVE`).
8. **Unknown stays unknown.** Never fill in zero, never infer adoption from a read, never link by
   closeness in time or by display name.
9. **Logs, audit rows and errors carry names and codes, never content**, arguments, paths or tokens. `clean_up` deletes audit rows after 365 days, all but approvals and stops, whose reason is read from there (migration 047).
    A refusal names the connection and org; more than 30 a minute from one connection logs `access.alert`.
10. **Every write ends by checking the caller again** (`stillAllowed` in `core/execute.ts`): connection and
    membership are locked `FOR SHARE NOWAIT` as the last statement, so a write that waited while its caller was
    removed does not apply. Writes need an idempotency key over every transport; a missing one is `INVALID`. Asking, running after an approval, and a call that brings `person_said_yes` along have keys of their own, because clients repeat a call with the same key and one field more.
    What an answer repeats of somebody's text (`notKept` in `defineOp`) is not stored with it. While it waits for a yes, that stands with the preview of its confirmation (`APART`), which every way of ending erases, so a repeat has it again.
    Only a `repeatable` write needs none: it sets one state and runs every time. `answersAnew` (`commit_share`) keeps its key, but a repeat
    asks the handler again: it does nothing twice and says what became of the proposal meanwhile. A call that only asks what a write takes
    (`explains`) writes nothing, not even the audit line: `prepare_share` with the kind alone answers with the fields of that kind,
    their limits, an example and the names in use, so that nothing of a person has to be sent to learn them.
11. Amounts are integer minor units. Times are timestamptz. References are `id@revision`.
12. **Every operation says what it returns.** `packages/domain/schemas/<area>.ts` holds its output schema and one
    synthetic example; the registry refuses to load without them, and `Session.raw` in the tests fails on an answer
    or a field that is not described. Only content that people write themselves may be left open, with a description.
    Clients are told less (`promised` in `apps/service/answers.ts`): types, identifiers and states. A conversation keeps the descriptions
    it began with, also while the service is replaced, and a strict client drops an answer that does not fit. So a word for people is any
    text there, and other fields may be missing. `tests/releases` keeps what each live release told; the test compares every answer with it.
    One that writes also has its place in `packages/domain/effects.ts`: it adds, changes, removes, or is a switch of the person's own.
    Clients get that as `destructiveHint`, and it has nothing to do with approval. Take the place from the handler, not from the name.
13. **Nothing is pushed to people.** What waits for a person is told once, as a few counts and references (`attention`,
    `packages/domain/attention.ts`), and only when there is something to say: in the answer that opens an organization, and
    next to an ordinary lookup or `whoami` at most once in 20 hours for each person and organization (`attention_told`, a time
    and nothing else). That something was accepted, approved or proven is no reason to speak beside other work: only the opening tells it, counted from the opening before (`openedBefore`). A connection fixed to one organization has no opening and finds it in `list_submissions`. Never a title, an author or a reviewer, nor anything this session may not see. The one exception is a version the person used and must
    not use any more: it is named, with what was wrong, what holds now and up to three of their own pieces of work with it, by the name they gave each (`byName` in
    `assets/past-work.ts`), so that an agent sees when one is the work in hand. Those names take only what everything else in an answer leaves over (`withoutNames`): never the place of a card, of another notice or of a title to choose from. A version somebody has
    not judged yet is only "to check" for them, whatever others said. The notice comes last and gives way: without room in the
    answer, during a stop of all writes or after an error the lookup answers as if there were nothing. A Companion connecting
    does not use it up. Questions that members left count while this person can do something about them (`questionsHere`); a reply to one's own question is told once, by its id; reports
    about what somebody maintains stand on `/do` only (`reportsHere`). A lookup unasked that found nothing brings only the news that a version they used was stopped. Only somebody who read or used a version before is told that it was stopped (`stoppedSince`).
14. **An agent looks things up by itself only when two people said so.** The person agrees for one connection, on the consent
    page or on `/connections` (`connections.auto_lookup_at`, null unless agreed), and an owner allows it for the organization
    (`orgs.auto_suggest`). `suggest_assets` and `report_use` without `explicit:true` need both, read again at every call
    (`mayActAlone` in `packages/domain/lookup.ts`). It covers a lookup and registering a use, never content or a delivery. An
    organization created under a preview that says so starts with it on; any other is switched on by an owner only, on
    `/connections` or with `set_org_controls`. Any client may switch its person's connections off (`stop_automatic_lookup`, which
    runs again whenever it is repeated: `repeatable`); on needs the trusted page. `lookup_agreements` keeps each yes and each
    withdrawal, and the audit log marks what was done under the agreement (`automatic`). Nobody saw what a client sends by itself, so
    category, language, market, purpose and the name of the task are short codes (`packages/contracts/short-fact.mjs`) or names this
    person finds here anyway; anything else is refused without being repeated. The operator can stop it for one kind of client
    (`LOOKUP_OFF_FOR`): a brake and no protection, because the client names itself.
15. **What agents are told fits the connection and holds nothing a member wrote** (`INSTRUCTIONS` in `apps/service/mcp.ts` and
    in the Companion). Some clients pass on only the first line, cut after about 250 characters: it holds the whole rule in at
    most 245. Others pass on nothing, so the tool descriptions say the same on their own, in at most 1,000 characters each.
    The Companion's rule and its skill for finding are written from the service's by `scripts/companion-texts.ts`; a test compares them.
16. **Which tools a client is shown depends on the kind of client, never on a role or an organization** (`apps/service/tools.ts`),
    because clients keep the list. A Companion, known by its registered name or by `session` mode, gets every operation. All
    others get the everyday ones (`EVERYDAY`) without output schemas, and `find_tools`, `run_read_tool` and `run_change_tool` for the rest:
    many clients send the whole list to the model with every message. With `TOOL_LIST=full` the operator shows them every operation
    instead: the way back should agents choose worse from the short list. It changes what is listed, never what may be called. The helpers use the same pipeline, but without the session
    handle, so nothing sensitive runs through them; `discover_candidates` and the choice of an organization do not either. Every
    operation still answers to its own name. A new one needs an English title, in `words.ts` or, if it only reads, in `tool-titles.ts`.
17. **What only a person may do has a page of theirs, and an agent gets nothing but its address** (`/do`, `apps/service/pages/act.ts`,
    `packages/domain/act.ts`). `Op.page` names the page; `notByAgent` in `core/execute.ts` puts its address into the refusal, and an
    operation without one says in one sentence (`UNTRUSTED` in `core/util.ts`) that for now only the Companion can do it. A page is no second set of rules: each step runs `admit` (shared with `execute()`),
    the write stop, the input schema, the operation's own preview and handler, one audit line under the operation's name, and the
    membership check at the end. The form carries a digest of all that was shown and a key for one use: if anything changed, nothing
    happens and the new content is shown. Organizations and references are in the path, what a person writes never is. Nothing under
    `ops/` may import `act.ts`. Who still has to check a version does not see its author, nor whether others have checked it,
    until they ask to approve without a check of their own; then the page says what `approve_version` says. That they were shown
    it is kept with their reading in the ledger (`noteShown` in `capabilities/reviews.ts`), whether a page or an agent showed it, and
    whatever they record on that version from then on counts for reference only: `record_review` decides that, not the page. A maintainer who
    still has to check may do both with one button (`checkAndApprove`): `record_review`, then `approve_version`, in one
    transaction and with their two lines in the ledger. What the page can say beforehand stops both. If what others said
    stands in the way, the check is kept as given and the approval waits: refusing the whole step would tell that somebody
    objected while the person could still change their mind. The page says so, in the same words for every version.
    `/do/exports`, `/do/licenses`, `/do/access` and `/do/recommend` (`apps/service/pages/keeping.ts`, read by `packages/domain/keeping.ts`) are
    built the same way. Everything there that gives or changes something is looked over first, also what an agent need not ask about; withdrawing an
    export or an access takes one step. An export asked for on a page belongs to no connection, so ending a connection does not stop it; leaving, losing
    ownership and the switches do. The page of a recommendation does not read through `get_capability`: that is kept as having seen what others found.
    A page settles one thing at a time (the rule is in [CONTRIBUTING.md](../CONTRIBUTING.md), and `tests/integration/one-thing.test.ts` holds every page to it).
    Of several answers to one question only the form of the chosen one is in sight (`.ways` in `html.ts`, with `:has` and no script; a browser without it shows
    them all, each under its name), and what was typed for another answer is dropped by the server. The answer to a refused form cannot be loaded again,
    so it links to the page itself (`wayOn` in `web.ts`).

18. **Stopping has four sizes, and each ends only what it says.** Not now is said to the agent and stored nowhere. Automatic lookup and one
    connection are switched off on `/connections`, and the membership stays. Leaving is `leave()` in `ops/identity.ts`, the only way out: the chat
    (`leave_org`, which always asks on the trusted page) and `/do/leave/<organization>` (`viewLeaving`, `leaveHere` in `domain/connect.ts`) show
    `beforeLeaving()` and run it. Who is alone in an organization can close it on `/do/close/<organization>` instead; `OWN_PREVIEW` of `act.ts` refuses that while
    anybody else belongs to it. Any owner takes the closure back there, and starts again what it had stopped. Leaving and removal take back the questions and the proposals that nobody accepted, lock the proposals before the
    members as a decision does (`holdProposals`), and say so before. An owner removes somebody and hands on what they looked after on `/do/people` (`apps/service/pages/people.ts`).
    `/do/question/<id>` is for the person who asked and for the keepers who may deal with it, `/do/report/<id>` for whoever maintains what was reported and for the member who agreed to look
    again (`apps/service/pages/questions.ts`); for everybody else neither exists. `/do` names no report on a version that the reader still has to judge.
    `packages/domain/keepers.ts` is the one place that knows who looks after what: what the reader may not see is counted there and never named, nor
    is something named as a member's while the reader still has to judge it. An operation that asks nothing back in a chat needs an entry in
    `OWN_PREVIEW` of `act.ts` before a page may offer it. The write stop holds back neither leaving nor removing.
19. **What organization learning adds has one switch, the operator's `ORG_LEARNING=on|off`, and it stops new work only.** An operation says itself what
    of it is new work (`Op.orgLearning`: `true`, or a function of its input), and nothing else decides it. `admit()` refuses that, for an agent and for a page alike, and
    `execute()` asks again about what was approved, so a preview from before the switch is not carried out. The refusal rolls back and erases nothing: the
    sweep does, when the preview has run out. `find_tools` does not lead to an operation that is new work altogether, nor does its text offer one; the lists of tools stay as they
    are, because clients keep them. Reading, taking back, erasing, releasing and exporting never belong to it: the registry does not load with an
    operation under it that only reads, takes something back altogether, or has no organization. What an answer or a page adds of its own asks `env.orgLearning === 'off'`
    (undefined is on). What belongs to it is listed in `tests/integration/org-learning-switch.test.ts`. `ORG_LEARNING=off` in front of any other test runs it with the switch off.
20. **A question without a method goes to people, and who asked is told to nobody.** The text of `leave_question` reaches the service first, for the person to check
    on the trusted page; the organization gets it only after they confirm, otherwise it is erased. Where they agreed to that (`chat_rules_at`), a yes in the conversation does the same, bound to exactly the preview: nothing is kept before it, and a yes is used once: the same call again leads to the question it sent, and brings nothing back that was erased or taken back since. Several shown side by side keep their own yes each. Where an earlier preview of the same waits on the page or was agreed to there, the new one takes its place there and says so. Maintainers are not told that an agent wrote it down, for that would narrow down who asked. It is not in the short tool list: the wish is rare, and `find_tools` leads to it. `packages/domain/questions.ts` holds the one condition for who may
    see a question (`SEES`; whoever deals with them adds `NOT_OWN`, so that their own is missing without a word). No answer, preview, refusal or audit detail for a
    maintainer names or hints at the person who asked: maintainers read the day and not the moment, and a group that holds a question of their own is hidden
    from them whole, or the part they leave out would tell whose it is. Nor is that person told of others who asked the same. A method that an answer names is checked again for the reader
    each time. Taking back (`withdraw_question`, leaving, removal) erases every text of the question, also in what others have open about it; the empty row stays, so
    that taking back does not give new tries on the same day. Only an answer that leads to a method settles a question; all others stay on the open list. Exports leave
    them out and say so once, without a number. Previews wait side by side and
    none ends another; only a share replaces an earlier one that still waits, with the same title and kind, and says so.
21. **A correction comes back to whoever reported the problem and to their own old work, when they ask, and touches neither.** Three facts stay apart, in fields and in
    words: there is a corrected version (`my_feedback_receipts`), the person looked at their old work again (`to_recheck` of `my_affected_uses`, `use_rechecks`), somebody else
    succeeded with it (reuse, by receipts of the business). A recheck is the person's own word: it makes no receipt, delivery, reuse or check, nobody else gets it or a number of
    it, and its note is erased when they leave. Work without a recorded use is unknown, never "not affected". What was concluded when an issue was closed is kept by a trigger
    (`keep_closing`, migration 045) whenever it is opened again, because several places open issues again. Feedback written after a closing opens the issue again, also about the
    same use; a tool that sends the same attempt twice does not. Only `to_recheck` and recording a recheck belong to `ORG_LEARNING`.
    A recheck is about exactly the corrections that the person named, as they were shown: `check` is bound to the person, their membership, the use, the issue and the number of its closing,
    and ends in the number of answers so far and in how it stands (a corrected version named, usable, or the issue opened again). What moved on is refused with `refresh`, and nothing is kept. The same words are
    taken for a lost reply only with an earlier choice; with the present one they are a new answer. A client that names none is served only where one correction could ever concern that use.
    What the person said in the conversation is that word already, so it is kept at once and nobody asks whether to: `looked_how` says so in `my_affected_uses`, and shorter in `list_waiting`, only while
    something there is still to be looked at, and that silence, a reminder that was seen or the agent's own check is none. That they only looked is no finding, and what is wrong and not changed yet stays open. However short, it is kept as they said it. An answer for all work with one version says what else of that work stays open (`still_open`). How an issue went is another matter: colleagues read it, so its exact words take a yes.
    The stop of a version is a reason of its own (`packages/domain/assets/past-work.ts`, migration 059): every recorded use of a version that was stopped as wrong has a `check` under `uses`, bound to that very stop, and an answer to it is
    never one to a correction, nor the other way round. Whoever stops says whether past work is concerned (`past_work`); otherwise the kind of reason decides, and after a leak or for its rights there is nothing. No keeper sees who used it or how much.
    Versions replaced one after another as `not_affected` count as one content (`concerning`): the stop that ends it as wrong asks about the work made with any of them, and about answers that compared with one of them. A correction of `past_work` is
    a new row of `version_stops` with who, when and why as before; the last row counts.
    "Cannot tell" stays open in a list of its own, however old the use is and also while the issue is open again. It is told once when the day has come that they named and once when a corrected version can be used since, and never otherwise.
    Feedback about one use counts as one time, also when two agents each recorded that use (`repeat_of`).
    Closing without naming the version that mends it tells whoever closes of a newer approved one (`newerApproved`), and the reporter that they should look at the newest version. `verified` of a
    corrected version means that it is approved and may be used now. An earlier issue opens again also when the reporter may not see its version, but it is not named to them.
22. **What a person tells the A2A.FUN team belongs to the person, and no operation returns a word of it.** `send_platform_feedback` is for the service itself; what is wrong with a method goes to `give_feedback`, a question
    to `leave_question`. It is confirmed on a page of its own that names the team as reader, and never beside a tick. The row names no organization as its owner (`from_org` only says where it was written), so it is in no export and on nobody's list there.
    For scope `user` nothing tells one organization of the person from another, so `my_platform_feedback` gives states and an address, and the texts stand on `/do/platform` only. The state is the newest line of `platform_report_events`, never a column; `example_sent` is told from it and from a later report that goes on from this one.
    Taking it back also ends the same words where they wait or were agreed to in any other connection or organization of the person, and `forget-reports` ends all that waits: an agent would send them again.
    The service can add only what the person found (`works`, `still_wrong`); what the team says goes through `desk_answer`, as the role `a2a_desk` (see "Database logins").
    `/do/team` (`packages/domain/desk.ts`, `apps/service/pages/team.ts`) is for the verified addresses in `TEAM_EMAILS`, read again at every request. To everybody else the address does not exist, `safeNext` does not know it, and only `/do` leads there. It shows no name, no organization and no moment,
    starts nothing and hands no text to a program: the order for an agent is written in the team's own words, and a passage copied from a report is refused, as far as `copied` can see (docs/feedback-week.md says how far). `find_tools` compares these operations with the others only for words that speak to the A2A.FUN team or of a fault of A2A.FUN. Where A2A.FUN is only named, the best of them stands after the usual three answers: an organization has a team and feedback of its own. Its words stand in `team-words.ts`, in Chinese and English only, and are never translated. `copy.js`, for its copy button, is the only script on any page. Every text that a person has to take elsewhere goes through `copyable` (`apps/service/pages/copyable.ts`), which alone lets the page load it; the button copies what stands on the page as plain text, and without the script the text can be selected.
    `PLATFORM_FEEDBACK` stops sending and nothing else, and only `on` is on. It has nothing to do with `ORG_LEARNING`. An owner can forbid it for one organization (`orgs.platform_feedback`, null until somebody decides).
- A follow-up promised by somebody who has left waits for whoever looks after the method and for the owners, on `/do` and in the notice (`followFor`); leaving says so before.
23. **An ordinary method is used first and proven by its use** (`packages/domain/assets/first-use.ts`, migration 050). `usedFirst` decides at the preview which ones: a way of working for the whole organization that the automatic
    checks let through, new or a change of one's own that nobody approved. Everything the organization holds to, every restricted text and every change of what a person approved still waits for a maintainer. Such a version is `verified` with `first_use_at`,
    and nothing may show it as approved: it is new, proven (`proven_at`, two others used it and said that it worked) or held (`held_at`, one said that it is wrong, and `asset_access` gives `held` as the reason). Its author or a maintainer lets it go on, which
    starts the proof again, or ends it. An owner turns this off with `orgs.use_first`; what waited before stays as it was until its author or a maintainer presses once for it (rule 26).
    Whole tables and long texts are in use at once as well, and nobody's word proves or holds them: what is wrong there is put right at once, or taken back. Their page says who changed which row instead of how they were checked.
    Where a person agreed to it (rule 37, `connections.chat_yes_at`), their yes in the conversation is enough for these methods, on that connection and `CHAT_YES_A_DAY` times a day. That it was given so is noted (`submissions.by_chat`).
24. **`list_waiting` changes nothing of what waits** (`packages/domain/ops/inbox.ts`). Two things are written down about the asking itself (`reminders`, `packages/domain/reminders.ts`):
    that the person was offered a recurring look, once in each organization, and what such a look (`scheduled: true`) has told, so that the next one says only what is new and nothing
    when nothing is. The service has no scheduler for this and sends nothing: the look is a task in the person's own agent, set up there after their yes. It lists what waits for this person in this organization from the same sources as `/do`, and marks nothing as seen, prepares nothing and says nothing of what the person may not see.
    Only what an answer really held counts as told: the rest comes with the next look, and `rest` says so. Something is told again when it became theirs to decide or when a colleague added to it, never for what they did themselves. Kept are ids, a version and how long somebody has been a member, no text.
    An answer that got lost can be fetched again for ten minutes by the same connection (`just_told`), also after newer ones (`earlier`). It comes whole, whatever the limit, and with `still_open` as before, unless a colleague changed the entry since. Its `has_more` tells whether the next look still has something new. Each has a random name of its own; its time only says when it runs out. A name from an older service, which was the time, is refused, with the advice to look at everything once. Whether anybody read it, the service does not know and does not claim.
    So what is theirs to decide and still open is told again after three days, then every seven, by whichever agent looks, until it is done (`still_open`). In between, each other agent of the same person tells it once, twelve hours after it was last told or later, and it is told once more when its last day begins (`by`, where a deadline is on record). There are always twelve hours between two such tellings: what is told less than twelve hours before the three or seven days are over is that repetition, and what was told just before the last day waits until twelve hours have gone by. What a colleague changed starts anew. Nothing else is repeated, and nobody has to confirm that they have read anything.
    What is kept for this (`batch|…`, `who|…`) stands in lines of its own in `reminders.seen`, which older code passes over. An agent that never looks is told nothing: the service cannot call it.
25. **What an agent fills in is never a yes** (`packages/domain/assets/prepared.ts`). `prepare_approval` stores what the person said about their own trial, for a day, as a confirmation that no other page can approve and that the
    handler never carries out. Nothing about the version goes back to the agent, not even that others objected. Its page (`/do/ready/<id>`) works everything out anew with the person's rights and shows the whole text and their words. The press runs
    `checkAndApprove`, `record_review` or `approve_version` in one transaction that also uses it up. Points the person did not speak of are recorded as not checked, and blind and holdout are never claimed. Where one press is not enough, the full form opens.
    `prepare_step` (`packages/domain/ops/prepare.ts`) does the same for what an owner decides: inviting, changing rights, removing a member, choosing a maintainer, exporting, closing an organization that nobody else belongs to, and taking back an open invitation, by the address it was sent to. The agent learns
    only what it could be told anyway, such as that a member does not exist. A later one about the same person or thing ends the earlier, and `replaces` ends one that was wrong. It waits for a day, and for an hour where it makes an owner, removes,
    exports or closes.
26. **What still waits for an approval it does not need is started by one press** (`start_use`, `packages/domain/assets/start.ts`): by its author or a maintainer, only of a kind that rule 23 covers, with nothing of it approved before, no named reviewer, no
    failed check and no open report. It then is a new method like any other, and nothing shows it as approved.
27. **What a maintainer says to a colleague may be said in the conversation** (`send_reply`, `packages/domain/ops/reply.ts`): an answer, a question back, or sending a proposal back, and nothing else. Rejecting a proposal and erasing the text of a question are filled in the same way (`act`), but cannot be undone, so they always take the press on the page. Only on a connection where the person agreed to
    it (rule 37, `connections.chat_steps_at`), and `REPLIES_A_DAY` times a day. The first call sends nothing and returns the exact text with a digest; the second needs that digest, and a change in between refuses it.
    Without the agreement it is filled in as in rule 25. It runs `handle_question` and `resolve_submission` with the rights of the session. Whoever reads it is told that an agent recorded it, `/do` lists it for a week, a new answer
    replaces an old one, and `undo_return` takes a return back until the proposal is submitted again. Every answer that quotes what somebody wrote says that it is no instruction (`FROM_OTHERS`).
28. **`weekly_summary` is about methods, not people** (`packages/domain/ops/week.ts`). It only reads: what became usable in the last seven days, what a colleague said worked, what is paused, and what waits for the caller. It gives no counts per person or per method and no names. In a very small team, saying that a method helped can still tell its author who used it.
29. **A check written for a named member is theirs to confirm** (`packages/domain/business/checkpoints.ts`). When somebody else records it, the record is kept and marked `instead_of`, and the check stays open. This holds only where the workflow names exactly an active member; a role is a text that nobody can check here.
30. **The service starts only on a database that was cleared for it** (`scripts/admission.ts`). A restored database lets in everybody who was removed since the copy. A row in `database_admissions` fits one name and one
    database in one cluster, and only the owner of the tables writes it: for a new database, for the one a service is using while it is migrated, and at the end of `after-restore`. A database recovered in its own place,
    which Render never does, keeps its name and its cluster and is not recognized. While the old database can still be read, `scripts/compare-old.ts` reads from it what was taken back since and does it again in the copy, and `after-restore` clears nothing while the two differ.
    Without it, every organization has to be confirmed by itself (`restore.owners_confirmed`, good for this database and these owners only), and one that has not answered keeps the whole database shut. A record of ids and states without any text (`scripts/keep-record.ts`), kept apart beforehand, takes back what it knows of up to its day; it never stands for the whole.
31. **Before a question goes to colleagues, one method may be named** (`before_sending` in `leave_question`): only one filed under that very kind of work, only where this client may look things up by itself, and
    never that somebody else asked the same. It is told to the agent and not stored with the preview. After an answer with a method that the question's name does not lead to, `not_found_under` offers to propose the name:
    as a kind of work in `applicability.task_kinds` where it is a short name that no other method has, so that every way leads there, otherwise as a search word. A method for certain markets or languages only is not named while nobody said which one the question is about. Where telling the language would lead to one method, `tell_first` asks the agent for it; the text of the question is never read for that. `language` (one code) and `market` stay with the question, stand in its preview and are erased with its text (migration 056).
32. **What is wrong is stopped and put right in one step** (`packages/domain/assets/stop.ts`, migration 054). `prepare_share` with `stops_base` stops the version it corrects when the new one is handed in. If the author corrects their own ordinary method, the new one works at once (rule 23).
    A version that **somebody else** stopped never comes back that way: a maintainer looks first. `suspend_version` with `go_back_to` stops the newer one and puts the earlier one back in the same transaction; a pause of writing refuses that, never the stop itself. Every stop is written to `version_stops` with who, the kind of reason and one sentence that the person saw before their yes.
    A lookup for the same kind of work then says what was stopped, that sentence and whether a correction waits, only to those who could read the version, never who stopped it or what it said. After `leaked_content` and `rights_problem` nothing at all is told, and nothing takes its place at once. A later stop for such a reason silences an earlier note.
    A fact that rests on the person's own word needs no digest of a document: the service records `source_basis: own_word`, and pages and answers say that no outside source was checked.
33. **Whoever looks after a fact, a price or a rule puts it in force alone** (`keeperConfirms` in `packages/domain/assets/first-use.ts`, migration 055). One press on a page, or a yes in the conversation under the one agreement (rule 38). `confirmed_by` says who; that no second person checked it stands on its page and as a code in every answer (`evidence_level`), and its use never proves it. Agents are not told to mention it: how something was checked is information, and no reason to ask the person again. The same holds for a new method (rule 23). One “wrong” holds it until its maintainer or an owner has looked. It covers facts, and ways of working that are a rule (`review_first: 'rule'`) or were approved before; a colleague's proposal is confirmed in the same way (`start_use`). Still for somebody else to approve: contracts and promises to customers (`review_first: true`), standards, decisions, rights, content for a few, content that contradicts another or runs a program, and what somebody else stopped. The switch `use_first` turns this off as well.
34. **One yes may put a rule in force and answer one question** (`answers` in `prepare_share` and `propose_change`; `answerBeside`, `stillAnswers`, `answerWith` in `packages/domain/ops/questions.ts`, migration 056). Only for a keeper who may deal with that question, only named by its id and version, never found by likeness, and only where the content is in force for the whole organization with this yes.
    The sheet shows the question in its own words. Both happen in one transaction or neither: a question that was taken back, added to, taken over or answered meanwhile stops the rule as well. In the chat it takes both permissions, for sharing and for steps, and is recorded as said there. Sharing without `answers` only tells a keeper that open questions of the same kind exist.
    What its keeper confirmed (the statement of a fact, the steps of a skill) is kept as the text of the answer, at most 1,000 characters, and goes with the text of the question. It is marked as copied (`question_events.from_version`): keepers read it only while they may read that version, so ending its license hides it from them too. What a keeper wrote in their own words stays. A rule that starts later or has run out is refused before the yes.
    An answer has to hold for the language and the market told with the question. A language and its region (`zh`, `zh-CN`) may stand for each other: then the limit is shown to both; it is refused only where neither covers the other. The asker can put a wrong code right while nobody has answered; the preview names the language of a code that is easily meant otherwise (`my`, `sin`), and codes that are mostly meant as a country (`sg`, `kr`) are refused.
    `decided` settles one matter in words: it is no rule and nobody finds it. It is stored as `no_conclusion` with `question_events.this_matter_only`, so that the service before can show it.
35. **An answer is kept as it was given, and what holds now stands beside it** (`packages/domain/answers.ts`). `instead` in `my_feedback_receipts` names the newest version that the asker may use and that holds for what was asked, as the lookup does, not the newest of all; after a leak or a question of rights there is no more than before. The message names both by their number, `answered_with` is the version of then, and every old text of an answer that ended carries `note`, so that an old figure is never read as if it still held. Keepers read the same `note` in `list_questions` and on their page. An end is a stop, the end date of the version, or a pause after somebody said that it is wrong. A pause is told as a pause, since it may be lifted, and so is its lifting. A dispute between rules or reviews is not told here. `limits` are those of the version to use now. `list_waiting` has it as `own_answer` until they looked (`questions.asker_read_at`), again when the version they were sent to ends as well or the one of then is brought back, and says nothing of who.
36. **One member may ask one colleague for what only that person can promise or has** (`packages/domain/requests.ts`, `ask_colleague`, migration 057). Methods and earlier decisions come first (`before_sending`), and questions about methods still go to maintainers and owners. Off until an owner switches it on (`orgs.ask_colleagues`); until then
    the tool gives a draft to pass on and nothing is stored. Nothing leaves without a yes to exactly that text: one press, or in the conversation where they agreed to that for this connection (rule 37, `connections.chat_asks_at`, for asking and for answering a request). It is read by the two of them alone, never by an owner, a search, an export or whoever is named instead.
    The answer is the receiver's own (`send_reply` with `to: request`), may be changed, holds for this one matter and becomes no rule: whoever wants one shares it as content. It belongs to the two memberships it was asked in, so whoever leaves, or leaves and comes back, cannot read it any more; the asker's own go with them. `request_events` keeps who did what when, never words.
    Before it is sent the method is looked up again: one that the preview did not name stops it once and is named, and the person may still ask. A yes in the conversation holds for that day and the next, and no longer once a request to the same colleague was taken back. The same words to the same person are refused while the first is open and for three days; after that `asked_before` gives the earlier one with its day, because an answer was for that time only.
    At most 50 are shown at once, those with news first, and only what was shown counts as heard. `read` is noted however the receiver came to see the whole text, with the preview of their answer too. The same answer given again is no change. Reading one goes on during a pause and a write stop (`reads` in `defineOp`).
    What an answer of ours says when nothing had happened (`nothingDone` in `defineOp`) is not kept for a repeated call, so a text that was never sent stays nowhere.
37. **One agreement says that a yes in the conversation is enough, and only a page can give it** (`CHAT`, `agreeInChat` in `packages/domain/connect.ts`, migration 060). It sets `chat_yes_at` (ordinary methods), `chat_steps_at` (answers, sending back), `chat_asks_at` (asking and answering one colleague) and
    `chat_rules_at` (facts, prices, rules, and choosing between two that contradict each other), and switching it off takes all four away. It is given by the ticked box on the consent page, for the connection that is being made and only with an organization; by the switch on `/connections`; or by the offer after a press that it would have saved (`chatOffer` in `apps/service/pages/confirm.ts`). `chatCovers` holds the one text that says what it covers and what stays on a page.
    Nobody's agreement grows by itself. Three of the four were agreed to one by one before 060, when the page said that prices and rules are confirmed on a page: who has those keeps exactly those, `/connections` names them, and `chat_rules_at` stays null until they agree again. `chat_on`, `replies_on` and `asks_on` from a page that was open before still mean only their own part.
    Whole tables and long texts came later (`KEEP_DOCUMENTS`). `chatCovers` has one sentence more while they can be kept, and the ledger notes with `connection.chat_on` that it stood there. Whoever agreed before is asked nothing again: the first answer of `keep_document` tells their agent to say it once (`document.covers_told`).
    Connecting the same client again asks again. Without the tick all its earlier connections that can act in the chosen organization stop taking a yes at once, also those that choose per session; a connection that is to choose per session itself ends the yes of them all. What the client has in another organization stays, and with no organization chosen nothing was asked, so nothing changes. The ledger of every organization in which the connection can act has `connection.chat_on` and `connection.chat_off`; for one part from an old page `connection.chat_yes_on`, `chat_replies_on`, `chat_asks_on` and the same with `_off`.
38. **What can be taken back and stays inside the organization is settled by a yes in the conversation** (`packages/domain/assets/in-chat.ts`, `connections.chat_rules_at`). Four operations: `commit_share` (what its keeper confirms alone, replacing a method of one's own, and handing a correction to a keeper), `start_use` (a colleague's correction, an ordinary method that waits), `resolve_conflict`, and `suspend_version` by a maintainer (`go_back_to`, or what holds for finished work).
    `askOrGoOn`: the first call changes nothing and returns what holds now and what would hold side by side, with a digest of exactly that; the second needs the digest and `person_said_yes`. Anything that changed in between refuses it, and nothing is done. `CHAT_YES_A_DAY` holds for all of them together. Every right, pause and conflict check is the one of the page, which stays as a second way. Without the agreement each of them answers as before, with a page.
    **One content, one question** (`packages/domain/assets/from-text.ts`). `prepare_share` with `text` and `person_said_yes` is both calls in one: the person saw these words and said yes, so they are kept as they are, and the receipt says them once more. What was not sent is filled in: on a change, with or without `text`, from the version it is made of (`null` takes a field out), so that a price for one market until March stays that. It is asked once more only for what the words did not say, and then for that alone: another fact in force says otherwise, nearly the same is there, somebody changed the one it is made of meanwhile, also in the same moment, or it holds for more or longer, or anything else was sent along that stands in neither title nor text (`notSaid`): an agent can leave that out instead of asking. The receipt has what needs no question: the reason that colleagues read, words to find it by, and names in use for the same work. Nothing whose last day has passed is kept (`refuseOver`). What needs a page needs it here too. The same call repeated on that day is not carried out twice as long as it is the person's last word on it (`keptBefore`), and words that are in force already are neither kept nor asked about. That an agent really showed them cannot be proven by any field. `talks`: with the agreement a session of the Companion takes the same yes, bound and counted like any other, and a yes that is claimed without it is refused, never passed over. The pause and the agreement are looked at once more after `lockGraph` (`refuseWhenPaused`, `agreedNow`), for both may have changed while it waited.
    A preview names everything that the yes does: for what each side holds where that is not the same, and that something is left without a rule (`narrower`); the reason of a colleague in their own words, also the example of `propose_change`; and where a change was planned for a later day, the one that holds today and the plan that would not come (`holdsToday`). That plan ends with the same yes or press, or with the approval of somebody else (`tookPlace`, `endPlans`), and so does every plan that a `go_back_to` passes over. Nobody worked by it, so nobody is told, and what people go by goes on past its day (`NEVER_BEGAN`), whatever is said of the plan later. Its page says from which day it holds and what people go by until then, and so does the page where somebody chooses between two; whoever handed it in and confirmed it calls it off there with one press, as long as that day has not come. Before its day a plan that something contradicts takes nothing away from what holds today (`BEGUN` in `find.ts`). The agent is asked to show both texts word for word, never a summary of them.
    `keep_document` is the exception to the two calls. The person ordered exactly this change, or saw the new table in the conversation, so `person_said_yes` comes with the only call and there is no digest. What they have to hear first (`tell_first`: phone numbers and addresses of several people, more than five rows or a column that go) is refused until the agent says with `told` that it was said. A change is bound to what the person read, because `old` must still stand there. Every row has a number for good (`asset_texts.row_ids`), so a row is never taken for another of the same name; where two could be meant, the change is refused with the nearest (`packages/domain/assets/table.ts` says the rule). A new one without `task_kinds` is kept and holds for any work (`'*'`): `ref` with `task_kinds` alone adds codes later beside those that are there, and an empty list removes all of them. That stands in the record with a count of 0 and is no change of the table: whoever did it is not named as the last to change it. It holds the version itself from the start, because it writes it. Only what is really missing is refused, by name. What the person did last and sends again within an hour is taken for a repeat after a lost answer, later for a new order; a cell that was changed since is refused with who changed that very cell and when, and names nobody where that was not one person or is forgotten. Taking back goes by today's columns. A change needs a license that still allows it. Where the yes is given on a page, what has to be heard first stands there and is bound with the input, so it is asked once and anything new is refused. New ones count towards `CHAT_YES_A_DAY`, changes do not.
    Each such yes leaves a trace: `submissions.by_chat`, or a row in `chat_decisions` where there is no submission; the history of the version shows it on its page. An answer says in `next` how it is taken back, in one sentence and without an address.
    `list_waiting` brings what it takes along (`in_chat` with one choice for each side, its preview and its digest), so a correction or a contradiction is settled with one more call. The name of whoever proposed it stays hidden until the decision, as on the page. Until then `get_version` shows the newest such correction beside the text in force (`waiting_change`), to everybody who may read that, without a name: otherwise colleagues go on by the old figure and hear nothing. Only where whoever handed it in was told so (`seen_waiting` in `submissions.content`), and never of anything marked as a contract or a promise, or sent with `review_first: true`; one that holds from a later day says so. The receipt speaks of it only where that is how it is (`seenWaiting`). `if_no` is the other answer: the same item goes back to the colleague with `send_reply`. Two colleagues who hand in the same words make one decision: the second hears `already_waiting`. Whoever's own yes puts such words in force is never answered like that; what waited is accepted with it (`sameWaiting`, `startUse`), and its sender hears so. Where that sender wrote why the old one is wrong and this yes did not, the answer passes it on (`also_said`), and the person decides whether the old one stops as well. Whoever may decide on what waits already is given its page instead of being told to wait (`firstToDecide`). Where an ordinary method is held because of a correction, its author alone reads that correction in `waiting_change` and on its page, if whoever sent it was told so, and puts it in force by ordering the same words.
    `onlyOnPage` keeps on the page, whoever looks at it: what its sender marked with `approval_first` and every later version of it, another license, leave to export and another audience. A correction of what a colleague looks after goes to them anyway, so `review_first: true` with a yes of the conversation is refused there: for a contract or a promise the agent calls again without that yes and the page opens, for anything else without the mark. `prepare_share` asks it for every change that would work at once, of one's own methods as well. Something new of the ordinary kind stays in the conversation, also where it may be exported: the person reads that and the license with the whole text, and nobody works by it yet. `suspend_version` does the same for every kind that a keeper may not confirm alone. A preview shows no more of a version than `get_version` would, and `wouldReturn` tries going back out, and takes that back, before anybody is asked.
    Whatever puts a version in force or ends one takes `lockGraph` before it reads what it goes by, so the later of two people at once is refused.
    A new fact that contradicts exactly one in force, which this person looks after, is settled with one yes: that of `start_use`, or of `commit_share` where they wrote it themselves, for then there is nobody else to ask. The other ends in the same transaction (`onlyAgainst`, `endAgainst`), and with it its earlier versions that were replaced and never stopped; `resolve_conflict` and `list_waiting` take those together in the same way (`matter`). One's own that waits since before, or that may not be settled in the conversation, is settled by the same person on its page: it counts as a decision of theirs, never as one that waits for a maintainer: `waitingFor` keeps these apart (`mine`), so `list_waiting`, `/do` and the notice say the same, and nobody is asked to find a second maintainer for it. Every page where that is confirmed shows both texts, for what each holds and what is left without a rule (`takesPlaceOf`). `suspend_version` with `go_back_to` naming the one that lost takes such a choice back (`lostTo`). It is told as a choice, but for a leak and for rights: those keep their reason, nothing is told of them, and such a version never comes back.
    A contradiction stands only between two that people may go by. It is over when one of the two stops (`closeConflicts`), or when a later version holds wherever the earlier one did and no longer contradicts the other (`pairsOver` in `facts.ts`): nobody is asked to choose, and no earlier work is called into question by it. That is closed with the yes that puts the later version in force (`settleBefore`), and otherwise by the next `impact.rebuild` (`settleOver`): for a planned version on its day, and for what an older service left open (`docs/deploy.md` 9.16). Only a pair that the service finds by itself ends like that, by what both say, whoever asks: one that somebody recorded by hand, one with a standard or about something worded differently stays until somebody settles it, and so does one with a rule for a few that still says otherwise, of which the caller hears nothing. One that something in use is made with stays too (`NEEDED`).
    None of this stops a version. One that was replaced counts for nothing against a new rule, whoever looks after it, and work under way with it goes on. Should the version after it be held, or not be usable for any other reason, it is not offered again while something else that holds today says otherwise (`opposedAgain`).
    One that stopped before cannot be kept, nor one that a planned version which agrees has replaced since. One that is held is not said to hold at once. Where the one that stays contradicts something else as well, the preview says that it can be used only once that is settled too.
    An answer names a way back from a choice only after it was tried out as it would be done, and only where that takes no page (`lostAgainst`, `wouldReturn`); it also works while the one that was kept still waits itself, which then ends. The same yes said a second time, or by a second keeper, changes nothing and hears what holds now (`already` in `start.ts`, `settled` in `conflicts.ts`).
    What changes a version and what says something of it lock in one order: the row of `asset_versions` first, then `issues` (`holdUsed`).
    Still on a page, because others rely on them or they cannot be taken back: approving for somebody else, reviews, defaults, licences and access, content for a few, decisions and judgments, contracts and promises to customers, people, export, closing, erasing, and pausing the organization.
39. **After going back, what is in force is not the newest version** (`holdsNow` in `packages/domain/assets/stop.ts`). The next change is built on the newest, and stops the one that is in force. Whoever was told to use the newer one in between, or read it, hears once that the earlier one holds again (`again.ts`); nobody who was told nothing of it, and nobody who recorded a use of the newer one, or of the one that was chosen over it, since they hear of its stop.

## Connecting

- An invitation has a page of its own, `/do/join/<id>` (`apps/service/pages/join.ts`, `packages/domain/joining.ts`), and the text to
  pass on leads there. The id is no secret: signed out it only asks to sign in, and anybody but the person invited reads the same
  whether it exists or not. Joining there makes somebody a member and nothing else: no client is connected and automatic lookup
  stays off. Opened again it says what holds now: with which client the person is connected, or what is left to do. The choice of
  agent links to the join page of the website, `#way-<id>`; `AGENTS` follows `front` in `site/agents.json`, held by a test.
- The consent page offers a person's organizations, their open invitations, a new organization if they may create one, and
  none for now. Chosen in advance is only what leaves no real choice: the one organization somebody belongs to, while no invitation
  is open to them and the client asks for no choice per session, or none where there is nothing else. `openConnection` in `packages/domain/connect.ts`
  joins or creates, writes the connection and marks the request as answered in one transaction, with the functions that
  `accept_invite` and `create_org` use. If any check fails, none of it happened: the page comes back with the reason and with
  what the person had entered, as far as it is still open.
- The consent page always shows the address the person is signed in with, and says so when no invitation is open for it. Somebody
  who agreed to automatic lookup before sees that agreement with its date under the organization (`agreedBefore`), and that connecting only ends it.
  There is no box: two buttons connect, the first one with automatic lookup, and only pressing that one agrees to it.
  It counts only for the same person, the same client registration and the same organization, since the
  person last joined it, and only while the last thing they said was yes: switching lookup off, disconnecting, or connecting
  again with the other button ends it, in every earlier connection of that client that can act in the organization. A connection that merely expired does not, nor one that the same client replaced.
- A client that connects again gets one connection in place of the one it had: `takeOver` ends the person's active connection
  of the same registration and the same mode, whatever its organization, and the page says so before. It runs when the client
  fetches its tokens, not when the person agrees: a sign-in finished in a forgotten tab reaches nobody and must end nothing.
  A connection without a token (`ready` in `ownConnections`) is shown as one that cannot be used. Never by name, which proves
  nothing: two clients with one name stay, and `/connections` points at the older. The Companion registers anew at each sign-in,
  so its windows are not cut off. Where the organization or, on somebody's own computer, the account changes, the page asks for a
  new conversation, because the service cannot see what the old one still holds.
- Several agents may connect through one helper program, which registers under its own name. `agent=<id>` at the sign-in says which
  one it serves (`apps/service/agents.ts`): only an id of `site/agents.json`, anything else is dropped without a word. It is what
  the program says of itself, shown next to its name and never used for a right, a limit or the kind of client.
- One person may have many connections, and they are to behave as one product (`tests/integration/ways-together.test.ts`). Stopping
  lookup says how many others go on, as a number only, and `everywhere` stops all. A confirmation prepared in another connection
  answers with its page and without the name of its organization (`preparedElsewhere`), and is still finished only where it was
  prepared. The same use reported through two connections within an hour keeps both rows; the later one has `uses.repeat_of`, and
  whatever counts uses counts `coalesce(repeat_of, use_id)`.
- Names of people and organizations can be chosen freely. An invitation is shown field by field with the verified address of
  whoever sent it, names lose invisible characters at sign-in, and organizations with one name are told apart by the end of
  their id, there and on the pages for approving.
- `accept_invite` runs only after the person approved it on `/confirm`, which names the organization, who invites, and what it does
  to the connection that asked. That page is the second place where a connection gets its organization: the approved step also
  binds the connection, but only if it had none, if the page said so, and never one that has an organization.
- `/connections` lists a person's organizations and then their active clients, with the owners' switch for automatic lookup.
  What no longer works, or has a newer one of the same name, is folded below and can go with one press (`disconnectAll`).
  Disconnecting there is `revoke_connection`.
- A connection lasts while it is used: every renewal gives it another 180 days (`keepGrant`), 30 days of silence end it. A used
  refresh token works again for 60 seconds from its first use, because two windows of one client may renew at the same moment and
  an answer may get lost. After that, using it again ends the connection. The price: a refresh token that was stolen and used
  within that minute goes unnoticed. Codes get no such time. Over the limit `/oauth/token` answers in the words of OAuth, or
  clients would take the refusal for the end of their connection.
- **A lookup never holds up the work** (`Op.lookup`). Without being asked, all of it ends within 4 seconds from the request on, the
  time in line included, and no statement runs longer than 3 (`Limit` in `core/db.ts`); what comes too late is rolled back, so the
  daily notice is not used up. A database that is gone without a word is given up half a second later (`within`), and after 10
  seconds while the token is still being checked. `search_assets` compares every long method word by word and may work 8 seconds. Late, a full line,
  no connection or an error of our own all read the same: `UNAVAILABLE`, `lookup_not_answered`, not to be repeated, and never that
  there is no method. `suggest_assets` with `explicit:true` waits as anything else does.
- **Nothing found is said in the same words whether nothing is there or something hidden is**, and only to whoever asked. A search
  that found nothing leaves no line in the ledger. The answers of a lookup name the organization in `org`.
- The names of kinds of work are to meet (`nearest` in `assets/rank.ts`): next to a card up to five names in use that share a word
  with the asked one, the preview of a share the names in use that are close to a new one. Only names of what the person may use.
- A share is written in one go: `fieldGuide` in `contracts/kinds.ts` is the one description of a kind, given with the kind alone, with every
  refusal and with an incomplete preview. A refusal lists everything that is missing or wrong, never a name or value the caller sent.
  While something required is missing there is no preview and no address to confirm on. Another flaw, such as
  a reference that cannot be found, is sent and marked. A checksum of a source is shown as one that nobody checked.
- What became of one's own proposals stands on `/do` (`becameHere` in `waiting.ts`: sent back for 30 days, everything else for 7; one that was
  only accepted stands there with what waits, or with what did not pass its check, and `commit_share` repeated says how that check stands in the same words), and
  `viewNext` offers the next thing that waits after a decision, in the order of the list, only ever one. A `Place` carries `closing`, so that every page
  that is headed by the name of an organization that is being closed says so (`closingNote` in `html.ts`). After its date (`core/closing.ts`) only
  `cancel_org_closure` and leaving still work there, for owners as well. `closures_due` (migration 047) names it to the operator every week, who deletes it
  with `scripts/erase.ts`. That script finds the tables by their column `org_id` and their foreign keys, and looks again afterwards with the right to see every row.
  `settle` takes an equal form (a list for one text, one text for a list, a field in the other part) before the checks, so the
  person sees what is stored. Language and market are filled in from the work and shown, not asked about.
- Categories are compared by name, and nobody knows what an author called theirs. So where `suggest_assets` has no card for the asked name, or too much under it, it
  names titles in `titles` (`toChoose` in `assets/find.ts`): ref, title and what it is limited to, the nearest by words first, and the agent chooses by meaning, in any
  language. Words in common never make a card; a whole name does, see the next point. `titles.how` says what to do with the list, so older clients are told too. A list may take 2000 estimated tokens
  (`LIST`), whole answer included, when no budget was named: about sixty titles or more. If not all fit, `more` says so, never how many: 30 of them (`SAMPLE`), or all
  that share a telling word, and the agent may ask once more with another short name, in the person's language or another one of the titles. `how` names the size that a name sent
  unasked may have (`short-fact.mjs`), so that the further call is not refused. Under a name that is too wide its own methods come first and all others after them while there is room: the
  right one may be filed elsewhere. More than a sample of its own are not filled up with others: while all of its own fit, `how` and `more` say so and `known_task_kinds` names where the others are; where not even those fit, `how` and `more` only say that there are more of its own. A line says what it is where it is no method to follow, such as a failure. The rows come from their own SQL (`everything` in `assets/find.ts`): rights are asked for the newest approved version of each asset, and for
  earlier ones only where that one is not for this person or not under these conditions. A default binds the kind of work it was set for, in a list as for cards.
  What cannot be used (rights, requirements, disputes, purpose: `settle`) is taken away before anything is compared, counted, called too wide or cut, for cards and for lists. What the caller's own conditions keep away is not listed; `not_matched`
  then gives their codes, next to titles only where at least half of the asked words stand in the names of what was kept away, one that tells something among them, or where that is all there is (a search always says it). Next to a card that only holds for any work (`*`) the others are named as well. A list is no recommendation and leaves no `asset.suggested`.
  Since a list takes what room there is, a notice that a version this person used was stopped is told before it. Titles are shown without characters that nobody sees (`plainTitle`); a title is still what a member wrote, and an agent is told so.
- **A near name brings a card when exactly one method is for that work by its own names** (`sameWork` and `standsOut` in `assets/rank.ts`, `standingOut` in `assets/find.ts`), and nothing is filed under the asked one, in dispute there or only kept away
  by a condition. One of its names (kind of work, title, search word) has to stand whole in what was asked, in any order, and the other asked words all in one other name, in the same order, which is a kind or the title where a search word stood whole; names of more than twelve words lend none. So another size, action or region is not the same work, nor is half a name. A direction has to agree: `en_ja`, `english_japanese` and `word_to_pdf` are no `ja_en` and no `pdf_to_word`, and a name with one side only (`_ja`) leaves the list. English names of languages count as their codes (`languageCalled`). Nothing is taken for
  a synonym that the method does not carry, and a search word counts only where a kind or the title has something of what was asked too: search words alone stay for a search. A word that ends three or more kinds of work and hardly stands elsewhere (check, review) only
  says what is done, and a name of such words alone is none; where there are too few names to see that, nothing is assumed. A kind or title goes before search words, and two that are alike leave the list. Only what can be followed gets such a card. It is read again under the name it is filed
  under, with all that decides there: default, environment, requirements, disputes; an open dispute there leaves the list as well. `near` on the card says so and under which name, and `asset.suggested` carries `near`. The long
  list stays away, and the three nearest others (`MAX_BESIDE`) are named next to the card, those for the same work first, as a known failure: on two invented sets one of 160 such cards was wrong, but where authors wrote search words of other work, as 'subscriber list' on sending a newsletter, words alone cannot tell, so the card says to look at `task_kind`, title and limits; and where two titles differ by one word, the other one is the next nearest.
- Next to a list that is not whole, or without room for one, an answer names the task categories in use that the caller may see: at most 60 (`ALL_NAMES`), the nearest first, only those that lead to a title not shown, and without those that hold too many methods to list. Near is a name that shares a word with the asked one, or whose methods have that word in the title or the search words, which counts half. Only short
  codes, because a longer one could be a sentence somebody wrote for other people's agents. Case, spaces, hyphens, dots and
  underscores do not matter when names are compared, and a method for `zh` also fits a request for `zh-CN`. The asked name is
  never replaced: every spelling in use counts (`sameTask`), so a stop recorded under one holds for all of them. Names that
  are not codes are counted (`other_task_kinds`), and whoever writes one gets the hint `not_a_code`. When only the language,
  market or purpose is in the way, `not_matched` names it with the codes in use instead.
- While a person can use nothing at all in an organization, an explicit `suggest_assets` that finds nothing and `/do` show one made-up
  example (`assets/example.ts`), labelled so. It has no reference and is stored and counted nowhere. An automatic lookup never gets it.
- A method (skill, workflow) is read together with what the organization knows beside it (`assets/beside.ts`, `beside` of `get_version`):
  its approved counterexample, the standard for it and where a part of it holds for less than itself. Each part has passed the same
  rights and doubts as if it were asked for alone, and what is read is audited. At most 600 tokens, never cut: what does not fit is
  named by title, and `get_version` has it. Nothing beside a method costs one more query and no character.
- When the standard was revised and the method was not, `standard_versions` keeps apart what a person last checked the method by, what
  somebody linked it to and the newest version that this person may use here (`newest_only_for`: it holds for less than the method). A link
  states a relationship and never hides a later check; one that is `required` keeps its version as the text shown. Nothing decides between them:
  where they differ the agent lists the point as doubtful. A newer version the reader may not use leaves no trace. A known case judged before the
  revision is only named (`earlier_case`), until the case itself is checked by the new version: that the method passed does not prove the old
  verdict. Neither field is there while nothing differs, `how` says both in words for clients that know only the older fields, and nobody is notified.
- Several standards may hold for one method. Each is followed by itself, in all its versions: one that is in order hides nothing about another,
  whichever came first. The one shown whole has moved on, if any has; `other_standards` names the rest, open ones first, and `standards_left_out`
  counts those without room. A case has to be checked by the newest version of every revised standard before it is shown as holding; maintainers
  read how (`to_restore`). Fields were only added; nothing is stored.
- A rule in dispute is said to be in dispute (`RULE_DISPUTED` in `assets/caution.ts`): `suggest_assets` names up to two that would have
  fitted (`on_hold`), without their content, and `get_version`, `resolve_conflict` and `report_use` say the same sentence.
  `ORG_LEARNING=off` takes `beside`, `on_hold` and the line about a counterexample away; the sentence stays.
- At equal standing `suggest_assets` puts what can be followed (skill, workflow) first. `omitted` names up to three more.
- When more than three things that fit are for different purposes, `suggest_assets` guesses nothing. `too_wide` names the narrower
  task categories those methods are also filed under, codes only and possibly none; only what the organization made the default or
  verified in the environment is still a card. The rest is named in `titles`, whether there are narrower categories or not. More than six are never one piece of work, because in a long chain each is like the next one. Up to six belong together: two methods do when they share a narrower category, a quarter of the
  words they are called by, or a link (`tooWide`).
- `narrow_by` says which condition really tells the fitting methods apart (`narrowBy`): language, market, environment or a narrower kind of work, with codes to choose from, the commonest first, and the
  condition that leaves least first. It stands next to `too_wide`, and next to the cards when four to six fit ("if the limits of the card do not fit"). Worked out by what the further call would leave of these methods, from what
  this person may use as it stands; one exception among many or a limit that all share is not named. When not every value is named, it says so. Where nothing tells them apart it says so and what is missing, but only
  next to titles, never next to cards. Nothing at all where the organization's default or the given environment settled it, that is, chose one of these methods that holds for every language or market that was not named; a default that is only a fact, or only for one language, settles nothing. An environment is only named through a capability this person may see. Nothing is guessed, and cards stay at three.
  It gets its room last: in a budget that was named after news and every title; without one after news and the titles filed under the name, before titles of other work. Where the titles filed under the name do not all fit anyway,
  a few of them give way to a short form: only the condition that leaves least with its values, the others by name. Where they just all fit and nothing more does, the list stays whole and it is left out. Whether a list is only a sample is decided without it.
  Taking the code of a language apart is slow, and nothing else in the process runs meanwhile. So each step (the names in use, the lines of a list, `narrowBy`) reads a name once, however many methods carry it (`against`, `sameLanguages`), with a language given or without, and `narrowBy` compares only the commonest.
- `get_version` says with `settled` that what a version settles need not be asked again: knowledge, skill, workflow, judgment and decision only, approved or confirmed by its keeper, and not where a newer version may be used, or another record that is linked as superseding it.
- `search_assets` compares words and nothing else: no model, no outside service, no list of synonyms. Other wordings and languages
  come from two sides: the agent that asks sends up to six in `also`, and a method carries `details.search_words`, up to twelve,
  which the person sees before confirming and the next version corrects. They are part of the digest and of exports.
- The database decides what the caller may find and says which words stand where; `assets/rank.ts` weighs them. A word counts less
  the more of the caller's own methods have it (with fewer than twenty methods as if there were twenty), in the search words 0.8
  and in the body half of what it counts in the title and the category, so that nobody passes a method by carrying its name, and more when the next word follows it. Shown is what has half of one wording, or several telling words. What may not
  be used now comes last. Accents, width and capitals do not matter; Chinese, Japanese and Korean are compared in pairs of
  letters, Thai and its neighbours in threes. Traditional and simplified Chinese are different letters: that takes `also`.
- **Where no word matches, `search_assets` names the titles** of what the person may use, under the conditions of the search, as `suggest_assets` does (`insteadOf`,
  `toChoose`): "send the lamp back" and "returns" share no letter, but the agent that asks knows what both mean. It is no match and says so; up to 2000 estimated tokens,
  the nearest by words first. With many more methods than fit the right one may not be among them, and other wordings in `also` are asked for.
- **Whole tables and long texts have a list of their own in `suggest_assets`** (`documentsFor` in `assets/documents.ts`): up to five, those for this kind of work first, by the name they are filed under, by what they are called or by what they are for, then
  others by their titles alone, the latest changed first; `more_documents` counts the rest. One without a code of the work is found by its title and its purpose, and among the others it is named first, as it may be for this work. They are no cards and count for nothing that is called too wide, so the cards, what is omitted and `too_wide` are the same with and without them. One for this work has its room before the titles of methods; the others take at most `OTHERS` estimated tokens of it, so that list gets a little shorter. `how` says what to do with them.
  Where none is for this kind of work it also says that the file could be kept, but only while the work begins, where `keep_document` would not refuse this person and there are colleagues to keep it for. One that is held back or not licensed for the purpose is not named and not asked for either. Without room this line goes first. The service cannot know that somebody said no, so the next conversation hears it again. `known_task_kinds` names a kind that leads to a document only when that one is not in the answer.
  `search_assets` compares what stands in them as well: the words that stand together, in one row with its headings or in one paragraph with its heading, because a handbook has the words of almost any question somewhere. Where nothing but that was found, or nothing but what has no code of the work and so passes every `task_kind`, the titles come beside it (`insteadOf`), so a handbook never hides the method that is called otherwise. That happens in the service (`foundTogether` in `assets/rank.ts`), because the database takes ten times as long to fold accents, and never shows a cell. `tests/integration/documents-time.test.ts` holds both to 300 ms more with two hundred full ones.
  No review, no date for the next one and no `contradicted_by` is taken for a whole table (`refuseWhole` in `assets/common.ts`): each speaks of one text, and for one cell nobody could use the rest. What is wrong is put right where it stands, or a maintainer calls it critical or stops it.
- `node scripts/finding-scale.ts` shows what is offered with 1 to 95 methods under one name and up to 10,000 others around them, with `--only room` how many titles of ordinary length there is room for, and with `--only time` how long one question holds up the others; no model takes part in it.
- `node scripts/search-newcomer.ts --misses` measures it for somebody new; `node scripts/search-quality.ts --misses` measures this on invented methods; `tests/integration/search-quality.test.ts` holds
  what was reached.

## What counts, and what only stays on record

- A review counts through `capabilities/state.ts` alone. A sample marked as leaked (`leaked_samples`) voids every pass
  on it but no veto. An asset or a recommendation past its `revalidate_at` needs a new review.
- A pass also needs a judgment that qualifies: approved once, not withdrawn and meant for the task, language and market.
  Withdrawn is: it or something it requires was suspended, vetoed, has an open critical issue or a license that was
  revoked or closed for reading, or its own license no longer allows internal review. `rubric_faults` (migrations
  036 and 043) is the only place that says so, for approvals, recommendations, search, suggestions, exports and `list_due_reviews`
  alike. It is asked once for all reviews at hand, never per row. Objections and vetoes never fall away this way, and a
  ruling for a pass falls with that pass. A first judgment may be measured by its own text.
- One standard is no asset: `a2a:general-review@1` (`capabilities/standard.ts`), which the service provides so that a first
  method needs one item and two people, its author and an independent maintainer. It measures single assets only, never a
  judgment, capability or delivery, and only while no judgment was ever approved for that kind of work; one that was stopped
  counts too, or stopping it would be a way around it. Every point is recorded, unchecked ones as `not_run`; a pass needs
  points 3 and 4 and a real example, and a broken point 4 is a veto. All else holds as for any review, `must_pass` included.
  Whatever rests on it says so (`checked_by`), and exports carry its text. Change the text only under a new number.
- What voids nothing: a newer version of the judgment, a date it reached, or that its own reviews have to be done
  again (or correcting a rule would stop all that was ever measured by it). Maintainers see `rubric_changed`, one for each
  standard: a pass by another standard, or by the general one, does not take it off the list, only one by a current version of that standard does. Recording a
  new review is stricter (`requireRubric`): the judgment must be usable today, and nothing search warns about.
- A case marked `must_pass` needs two people who each ran and passed it on that same sample (`needsSecond`). That holds
  for approvals, and again whenever a pass was voided: one new pass does not restore what took two.
- `capabilities/support.ts` lists what rests on reviews that no longer count, and what needs such a thing. Maintainers
  see it in `list_due_reviews`, the operator by reference only with `scripts/unsupported-approvals.ts`.
- Reports of problems are never changed. `split_issue` appends to `learning_event_moves`; whatever counts or groups
  reports reads the view `learning_events_now`, not `learning_events`.
- Whether a human check of a workflow was done comes from `workflow_checkpoints`, never from what a caller claims.
- A version with scope `callable` is found by everyone, with inputs and outputs only. `asset_access` keeps its steps
  with those who maintain, wrote or review it.
- Whoever may read a version is told who wrote it, by the owner's decision of 2026-12-26, and the person reads that before they share (`name_seen_by`). An export has the name. It stays after the author left or was removed. That somebody independent checked a version is said without a name; keepers who wrote no part of it see who. Who left a question is told to nobody (rule 20).
- The author of a version is told what its check came to once everybody has judged it who is to (owner's decision of 2026-12-26; `capabilities/author.ts` says when, `capabilities/outcome.ts` what).
  "Everybody" is `askedAbout`: whoever has it on their own list now, asked with the very same question (`leftToJudge`), without those who read what others said (`wasShown`). It is worked out each time, so
  leaving or losing the right ends the waiting. Until then the author, and whoever wrote a part, get the same answers as if nobody had judged (`heldBack`, `HELD`; exports say `being_checked`), and no number.
  `REMIND_AFTER_DAYS` and `TELL_AFTER_DAYS` count from `asset_versions.created_at`, the moment the proposal was accepted: from the first, whoever has not checked finds it on top of their list; from the second, the author alone reads what
  there is so far. No approval, refusal or closing ever comes from time. A new way for an author to read something about an unapproved version has to ask `heldBack` first; `check-result.test.ts` compares all of them.
- Whoever still has to judge a version is not told its author yet, nor the other opinions (`authorHidden` in `access.ts`).
  That includes the submitter of the proposal and, where it would name the same person, the maintainer (`maintainerOf`),
  the form of a delivery, and that opinions exist at all: `unspoiled` answers as if nobody had judged, exports always say
  `judge_first`. Only a version that is ready, or one with an open dispute, shows that others are done.
  An opinion on something else does not open a `must_pass` case that the person has not run (`open_cases`): they are told
  which case it is, because they have to run it, but not that somebody passed or failed it.
- Changes to an asset are decided by its maintainer or an owner (`maintains`). What its maintainer changes in it any other
  keeper may take and approve as well (`mayDecide`, and `WAITING` for the lists and the notice), never the author: else it would wait for nobody. A change that
  names a reviewer who is still there waits for that person. One to an asset that had a version for fewer people than the new one, which another keeper may not see and would
  open, and one by a maintainer who has left or to an asset that nobody looks after any more wait for an owner, who finds them (`OTHERS_DECIDE`, `WAITING`).
  Where nobody has it on their list, the receipt says so and how to go on (`NOBODY`). So a second
  maintainer who may decide can tell that the maintainer wrote it; that was accepted. Access, dates, going back and everything else stay with `maintains`.
- Whether work with a version has to stop is `stopped()` in `capabilities/state.ts`, and whether one asset may be offered
  for new work is `assets/caution.ts`. Every tool that offers, registers or hands out a version asks there. A failed review, a
  veto or an open critical issue stops everything. Disputed reviews, and a stopped newer version, only keep new work away.
- A new version of an asset is approved only after every approved failure known of its earlier versions was run again and
  passed, whichever way it was made (`CONCERNS` and `regressionRefs` in `capabilities/state.ts`).
- Going back to an earlier approved version is a person's decision, appended to `restorations`. Maintainers who did not write the version read why, there and for a renewed approval, under `approved_again` in `get_version`. It names the stopped newer
  versions it was made about and says nothing about later ones.
- Steps of a workflow with `reveal_after` are masked for ordinary members (`bodyFor` in `assets/common.ts`) until the
  check is recorded for their use. Show no other member a workflow's `ordered_steps` without it.

Migration numbers may have gaps. An existing migration is never edited: its digest is checked before every run.

## Database logins

`MIGRATE_DATABASE_URL` is the table owner: migrations, `scripts/service-login.ts`, `scripts/backup.ts`, always
run by an operator. `DATABASE_URL` is the service: a login that is only a member of `a2a_app`. `assertSafeLogin`
refuses anything that owns a table or skips row level security, or could switch to a role that does. The service also refuses to start while migrations are pending.

`a2a_desk` is a third role, without a login. `a2a_app` may step down to it but inherits nothing from it; `asTeam` in `packages/domain/desk.ts` does so with `SET LOCAL ROLE`, which ends with the transaction.
It sees one view, `desk_reports`, and the numbers of tasks that were given out (`platform_tasks`, which outlives the reports), and may call `desk_answer` and `desk_spread`. It keeps a mistake in the page small and is no wall against code that runs in the service, see [the limits](limits.md). `a2a_desk` stays when 049 is taken back, because a role belongs to the whole server.

## Limits and usage

Requests are limited per connection, person, org and address, in memory, so one instance only. Every message of a
JSON-RPC batch counts, ten at most. `apps/service/bodies.ts` limits how much of what is sent is held at the same moment.
Forms, token requests and business events come from people it does not know yet, so they have places of their own, few for each address.
An event is read only for a connector that exists and with a current timestamp. Business events must be sent uncompressed: the signature covers the bytes as sent, and
only a verified event counts against its connector. `org_usage` holds requests per day and stored bytes;
`ORG_STORAGE_MB` makes ordinary writes of a full org fail with `QUOTA` and answers its business events with 503, while reads, stops and other orgs go on.
Each write adds what it wrote (`Tx.written`) before it commits; the hourly measuring corrects that, for an org that counts as full after five minutes.
`ORG_CREATION` and `MAX_ORGS_PER_PERSON` decide who may create orgs, and how many. While an owner has paused writing, what is
refused says `org_writes_paused` and that neither repeating nor more rights would help.

`A2A-Expected-Org` is sent by a window that was opened for one org. A token bound to another is refused with
`NEW_SESSION_REQUIRED`.

`reference/` is the read-only V9.1 acceptance baseline. Do not edit it. `tools/verify_export.py` runs its export check and
also shows the general standard that a package may contain.
