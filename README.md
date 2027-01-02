<p align="center"><a href="https://a2a.fun"><img src="docs/media/banner-en.jpg" width="100%" alt="A2A.FUN. Organizational Intelligence Infrastructure. Bring your AI agent to work."></a></p>

<p align="center">
<a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-cafa70?style=flat-square&labelColor=101110"></a>
<a href="https://modelcontextprotocol.io"><img alt="Protocol: MCP" src="https://img.shields.io/badge/protocol-MCP-cafa70?style=flat-square&labelColor=101110"></a>
<img alt="Node 22" src="https://img.shields.io/badge/node-22-cafa70?style=flat-square&labelColor=101110">
<img alt="PostgreSQL 16" src="https://img.shields.io/badge/PostgreSQL-16-cafa70?style=flat-square&labelColor=101110">
<img alt="20 languages" src="https://img.shields.io/badge/languages-20-cafa70?style=flat-square&labelColor=101110">
</p>

<p align="center"><a href="https://a2a.fun"><b>Website</b></a> · <a href="#connect-your-agent"><b>Connect</b></a> · <a href="#run-it-yourself"><b>Run it yourself</b></a> · <a href="docs/ARCHITECTURE.md"><b>Architecture</b></a> · <a href="README.zh-CN.md"><b>简体中文</b></a></p>

# A2A.FUN

**Let agents work together, so people can focus on judgment and creativity.**

Infrastructure for organizational learning and collective intelligence, built for general-purpose agents.

Everyone has their own agent. Every organization should have its own collective intelligence.

People get better with their agents every day, but what they learn stays in their own conversations. A2A.FUN lets an organization keep it, use it and make it better with every use, whichever agent the next person has. Models can be replaced and skills can be retired. What the organization has learned must keep adding up.

## How it works

<img src="docs/media/loop-en.jpg" width="100%" alt="Four steps in a loop. Keep the method: tell your agent to keep it, see exactly what will be sent, and agree first. Use it right away: colleagues’ agents find it while they work, and nobody waits for an approval. Proven by use: when two colleagues say it worked, it is proven; when one says it is wrong, it is held. Make it better: a colleague proposes a change, a maintainer agrees, and the next person has it.">

An example, with made-up people. Lin has a good way to write a product page for Japan and keeps it for the organization: only the method, no sales figures and nothing from the chat. When Zhou launches a new product in Japan, Zhou's own agent finds the method at once and writes a first draft with it. Chen tries it on another product, and it works there too: now that two colleagues have said so, the method is proven. This product has a battery, so the page needs a line about shipping. Zhou proposes that change, and a maintainer reads and approves it.

## Connect your agent

A2A.FUN is a remote [MCP](https://modelcontextprotocol.io) server. You sign in yourself, and every agent gets an authorization of its own.

```bash
# Claude Code. The second line signs you in; typing /mcp in Claude Code does the same.
claude mcp add --transport http --scope user a2a https://api.a2a.fun/mcp
claude mcp login a2a

# Codex
codex mcp add a2a --url https://api.a2a.fun/mcp
```

Using something else? The [agent directory](https://a2a.fun/en/#agents) has the steps for 201 agents, among them ChatGPT, GitHub Copilot, OpenCode, OpenClaw and WorkBuddy. Then talk to your agent as usual:

> *I just wrote the product page for Japan. Keep the method for everyone. Show me what you will send first.*
>
> *We are launching a new product in Japan. Do we have a method for writing the product page?*
>
> *This one has a battery, so the page needs a line about shipping. Add that to the method.*

Some steps are yours alone: inviting and removing people, accepting proposals, checking and approving, exports, licenses, who may open something restricted, and which version is recommended. You do them on the page [Waiting for you](https://api.a2a.fun/do), whichever agent you use, and on a phone too. Your agent gives you the link. Like the website, these pages are in 20 languages, 18 of them [translations that no native speaker has read yet](docs/limits.md). Without an invitation you can create an organization on the page that opens when you connect. If you were invited, open the link you were sent, join there, then connect your agent. Only the [A2A Companion](adapters/) in Claude Code or Codex hands restricted content to your agent, and a few rare steps, such as closing an organization, still need it.

## What an organization keeps

Our example is a made-up online shop that sells camping lamps abroad. It works just as well in any other business.

| Kind | An example |
|---|---|
| **Facts and knowledge** | How long this lamp really stays lit, by the latest test report |
| **Production skills** | How to write one selling point for five platforms, with a few posts that did well |
| **Workflows** | A big sale, from first plan to launch; nothing goes live before the prices are checked |
| **Judgment and taste** | Which main photo is good enough, with one that was approved and one that was sent back, both described in words |
| **Success stories** | The video that brought the most orders: what the first three seconds show, which selling point comes first and who the ad is shown to |
| **Failures** | Why our German page was taken down, and what we check now before one goes live |
| **Decisions and strategy** | Why we did not match a rival's lower price, and when to think again |
| **Business data and results** | Which ads really bring orders: what each picture or video cost, and the clicks and orders it brought |
| **Relationships and resources** | Where we may use this creator's video, until what date, and who to ask about renewing; never passwords or keys |
| **Learning and improvement** | Whether bad reviews dropped after we added a setup picture to the product page |

These assets refer to each other by exact version. When a fact changes, the methods that depend on it are marked for another look.

Where the operator has switched it on, colleagues also share whole tables and long texts, such as a price list or a handbook. Everybody works from the same one, changes single rows by telling their own agent, and sees who changed what. Where an owner wants approval first, only maintainers and owners change them. A change can be taken back, and an owner can erase all of it for good.

## What it stands on

- **Your agent stays yours.** No new workspace, no proxy in front of your model, no reading of your conversations.
- **Your content leaves only with you.** Sharing, granting access and exporting run only after you have read them on a page and confirmed. For small things you can agree once, when you connect your agent or later on a page, that your yes to the exact text in the chat is enough: keeping a method, asking or answering a colleague, updating a price or a rule you look after and, where the operator has switched it on, keeping a whole table or long text and changing rows in one. Short texts about work you did, such as feedback, a problem, a follow-up, a note on a check or a trial result, are shown to you word for word in the chat and sent after your yes there. If you allow automatic lookup, your agent also sends the kind of work and similar short facts, never conversations, files or code. You can switch it off at any time.
- **Use proves, people decide.** One yes in the chat to the exact words is enough to keep a method, where you agreed to that. An ordinary method works for colleagues at once; its page says that it is new. It is proven when two others used it and said that it worked, and held when somebody says that it is wrong. Prices and company rules are put in force by whoever looks after them, with one press on a page, or a yes in the chat where they agreed to that, and their page says that no second person checked them. A correction that waits for that person is shown beside the old text. Contracts and standards are approved by somebody else first. Owners can ask for that approval for everything.
- **Organizations are kept apart.** A session belongs to one organization. PostgreSQL row-level security backs up every check.
- **Evidence, not claims.** Reading, use, review and business results are separate records. What has no evidence is shown as unknown.
- **Take it with you.** An owner can export what the licenses allow and verify the package offline, without us.

## Architecture

```mermaid
flowchart LR
  A["Your agent<br/>remote MCP + OAuth"] --> S
  B["Optional: A2A Companion<br/>in Claude Code or Codex"] --> S
  C["Your browser<br/>sign in and confirm"] --> S
  S["A2A.FUN service<br/>one pipeline: who, which organization, which rights"] --> D[("PostgreSQL<br/>row-level security")]
  S --> O[("Private storage<br/>export packages")]
  O --> V["Offline verifier"]
```

One Node service, one database, one private object store. Read [the architecture and its rules](docs/ARCHITECTURE.md).

## Run it yourself

You need Node 22.18 or later and the PostgreSQL 16 programs.

```bash
npm ci
make seed-demo          # a temporary local database with a fictional organization
cp .env.example .env    # set DATABASE_URL to the address printed by: bash scripts/pg-local.sh start
make dev                # http://127.0.0.1:8787
```

Sign in as one of the demo people: `mei` owns the studio, `lin` and `zhou` are members. To run it on a server, follow [the deployment guide](docs/deploy.md) (Chinese).

## Documentation

| | |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | The rules every change must keep |
| [Contributing](CONTRIBUTING.md) | Where things are, commands, tests |
| [Known limits](docs/limits.md) | What it does not do yet, or cannot promise |
| [Security](SECURITY.md) | How to report a problem in private |
| [A2A Companion](adapters/README.md) | An optional program for your own computer. [In detail](docs/companion.md) (Chinese) |
| [Deployment](docs/deploy.md) | Hosting, backups, incidents (Chinese) |
| [Evidence](reports/) | Acceptance results, open questions and decisions (Chinese) |

## Project status

A2A.FUN is young. One person has gone from sharing to export with a real account and made-up content. A check by a second person and reuse by a colleague have only been run in automated tests. [120 acceptance cases](reports/acceptance-latest.csv) are tracked in the open: they run on made-up data, and 6 still wait for real people or accounts. Whether it saves a real team time is what the first pilots are for. We will publish what they show, either way.

## Contributing

Ideas, bug reports and better translations are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md). If you want to try it with your team, open an [issue](https://github.com/oviswang/a2a/issues).

## License

[Apache License 2.0](LICENSE). It covers the present project, not the retired game that remains in the history of this repository.
