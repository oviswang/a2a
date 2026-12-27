# A2A Companion for Claude Code

[中文](README.zh-CN.md)

After you install it, nothing happens until you ask for something, agree to automatic lookup on the authorization page, or switch reminders on in a project.

## What it handles

| | By default | When switched on |
|---|---|---|
| Lookup and sharing | Only when you ask. Search words are sent directly. Anything to be saved is first shown to you in full on this computer, or takes effect only after you confirm it on the secure page | The same |
| Automatic lookup | Off | One tick on the authorization page. When work starts, it looks once, by kind of task, in the organization chosen for this session. When a method was really used, it records that. It sends only short facts such as the kind of task and the language, the version of the method and a short task name, and does not ask each time. If a new session has no organization yet, it asks you once, in one sentence, which to use |
| Reminders in a project | Off | Only in this project, and only in sessions where an organization is chosen: whether a registered check passed, how many times files changed, and the end of a turn |
| Never read | Conversations, prompts, source code, command output, environment variables, other sessions | The same |
| Who may receive something | Nobody | Only the organization you chose for this session. Reminders themselves send nothing |

## Install

You need git and Node.js 18 or later. Get a copy of the repository, build the package, then install it from the local folder:

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
node packages/companion-core/package.mjs            # writes dist/companion
claude plugin marketplace add ./dist/companion
claude plugin install a2a-companion@a2a-fun --config service_url=https://api.a2a.fun/mcp
```

Only if your organization runs its own service, use the address it gave you instead. It ends in `/mcp`.

To try it once: `claude --plugin-dir ./dist/companion/a2a-companion`.

Then say "sign in to A2A" and "use the organization …". People who were invited can accept the invitation on the authorization page and need no other step. To switch reminders on, say "switch on A2A reminders in this project, the check is npm test".

When this version of the client has not been checked on your kind of computer (records so far are from linux-x64; on macOS and Windows run the check once), you stay signed in. Your agent tells you once why, and which command runs the check. See "客户端更新以后，或换到没有检查过的电脑" (after a client update, or on a computer not checked yet) in [docs/companion.md](../../docs/companion.md), in Chinese.

The Companion's own questions, its command line and the page it shows after the sign-in are in Chinese or English: that follows your browser when you signed in, and before that your computer. Any other language gives English. The pages of the service are in 20 languages. What the service answers is in English, and your agent speaks your language.

At the start of a session it looks in the client's own list of connections, yours and the project's, only for an entry that leads to A2A.FUN. If there is one, your agent tells you once. Both can stay: the same work is looked up only once.

Added the Companion by hand earlier, under the name `a2a`? It goes on working. The direct connection from the website uses that name too, so before you add it, remove the old entry in the folder where you added it: `claude mcp remove a2a -s local`. To keep the Companion as well, add it again as `a2a-companion`, see below.

## Without the event extension

Switch off this plugin's hooks in Claude Code (setting `disableAllHooks`), or register only the MCP server:

```bash
claude mcp add a2a-companion -e A2A_SERVICE_URL=https://api.a2a.fun/mcp -- node <absolute path of dist/companion/a2a-companion/companion>/bin/a2a-companion.mjs mcp --client claude_code
```

Lookup, previews and sharing work as usual. It then notices nothing that happens on your computer, so say it yourself: "write down what we learned here".

## Pause and remove

- Pause: say "pause A2A". Reminders and sending stop at once.
- Switch off automatic lookup only: say "stop looking things up automatically". It works at once, also while paused or offline. You can also open the `/connections` page of the service address and switch it off or on again there, or disconnect a client.
- Switch off reminders in one project: run `node <plugin folder>/companion/bin/a2a-companion.mjs disable` in that project.
- Remove: first say "delete everything A2A keeps on this computer" (this signs you out and clears drafts, queue, cache, confirmations and credentials), then run `claude plugin uninstall a2a-companion@a2a-fun`.
- Or run `node <plugin folder>/companion/bin/a2a-companion.mjs uninstall` in a terminal. It clears every folder that trying and installing left behind and lists the result for each.
- If you only disable the plugin in the interface, no program runs, so nothing is cleared. First say "delete everything A2A keeps on this computer".
- What was already shared stays as it is, and so does any formal archive that the organization authorized separately.
