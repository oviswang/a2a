# A2A Companion for Codex

[中文](README.zh-CN.md)

It starts in your personal space. As long as you do not sign in or switch reminders on, it does not use the network.

## Install

You need git and Node.js 18 or later. Get a copy of the repository and build the package:

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
node packages/companion-core/package.mjs            # writes dist/companion
```

Put `dist/companion/codex` in a fixed place. Below, `<COMPANION>` is the absolute path of the `companion` folder in it.

```bash
codex mcp add a2a-companion --env A2A_SERVICE_URL=https://api.a2a.fun/mcp --env A2A_RUNTIME=local_cli -- node <COMPANION>/bin/a2a-companion.mjs mcp --client codex
```

Only if your organization runs its own service, use the address it gave you instead. It ends in `/mcp`.

You can also copy the content of `config.toml` into `~/.codex/config.toml`.

- `A2A_RUNTIME=local_cli` is only for the terminal on your computer. Codex does not tell the Companion whether it runs in a terminal, an editor or the cloud. In an editor or the cloud, leave this out: the Companion then works in a restricted mode with one organization.
- After the first sign-in, start a new session. Codex 0.180.0 reads the list of tools only at the start.

This is all you need for lookup, previews and sharing. Nothing that happens on your computer is noticed.

When this version of the client has not been checked on your kind of computer (records so far are from linux-x64; on macOS and Windows run the check once), you stay signed in. Your agent tells you once why, and which command runs the check. See "客户端更新以后，或换到没有检查过的电脑" (after a client update, or on a computer not checked yet) in [docs/companion.md](../../docs/companion.md), in Chinese.

The Companion's own questions, its command line and the page it shows after the sign-in are in Chinese or English: that follows your browser when you signed in, and before that your computer. Any other language gives English. The pages of the service are in 20 languages. What the service answers is in English, and your agent speaks your language.

At the start of a session it looks in the client's own list of connections, yours and the project's, only for an entry that leads to A2A.FUN. If there is one, your agent tells you once. Both can stay: the same work is looked up only once.

Added it earlier under the name `a2a`? It goes on working. The direct connection from the website uses that name too and would replace it without a word. So before you add that one, remove the old entry with `codex mcp remove a2a`, and add the Companion again as above.

## Optional: automatic lookup

The authorization page has an option that is not ticked beforehand, "Look up this organization's methods automatically while working". Once you tick it, Codex looks once when work starts, by kind of task, in the organization chosen for this session. When a method was really used, it records that. It does not ask each time. If a new session has no organization yet, it asks you once, in one sentence, which to use. It sends only short facts such as the kind of task and the language, the version of the method and a short task name, never conversations, files or code. To switch it off, say "stop looking things up automatically" or open the `/connections` page of the service address. Only that page can switch it on again.

## Optional: reminders in a project

1. Replace `<COMPANION>` in `hooks.json` with the absolute path and save the file as `~/.codex/hooks.json`. If you already have that file, merge both parts into it.
2. Open Codex again, check the commands under "Hooks need review" and trust them. Untrusted, they do not run.
3. In the project, say "switch on A2A reminders, the check is called unit, the command is npm test", and agree as asked. What fits is asked in a dialog. For the rest you get a command that shows the full content in your own terminal, where you decide.
4. From then on, let Codex run this check with `node <COMPANION>/bin/a2a-companion.mjs check unit`.

Step 4 is needed: in the events of Codex, a command that succeeded and one that failed look the same. Only the output differs, and the Companion does not read output. `check` records only whether it passed.

Events it handles: the end of a command (only whether it is `check <name>`), changes to files (only how many) and the end of a turn. It does so only in projects where you switched it on and in sessions where an organization is chosen, and it never sends anything to anyone by itself.

## Pause and remove

- Pause: say "pause A2A".
- Remove:

```bash
node <COMPANION>/bin/a2a-companion.mjs uninstall --client codex   # signs you out and clears what is kept on this computer
codex mcp remove a2a-companion
```

Then remove both parts from `~/.codex/hooks.json`, and last delete `<COMPANION>`. What was already shared stays as it is, and so does any formal archive that the organization authorized separately.
