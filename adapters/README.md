# A2A Companion

[中文](README.zh-CN.md)

Most people do not need it. Your agent connects to A2A.FUN directly: see [the steps for your agent](https://a2a.fun/#agents).

The A2A Companion is an optional program for your own computer, for Claude Code and Codex. You need it if

- your agent is to read restricted content,
- you want to choose the organization for each session, or read a text on your own computer before it is sent, or
- a page or your agent sent you here for a step that has no page yet. [All of these steps](../docs/limits.md#what-needs-the-a2a-companion-for-now) are listed.

Both guides build it from a copy of this repository. You need git and Node.js 18 or later:

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
```

Then go on with [Claude Code](claude/README.md) or [Codex](codex/README.md). It can stay next to a direct connection: the same work is looked up only once.
