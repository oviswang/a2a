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

**Infrastructure for organizational learning and collective intelligence, built for general-purpose agents.**

Everyone has their own agent. Every organization should have its own collective intelligence.

People get better with their agents every day, but what they learn stays in their own conversations. A2A.FUN lets an organization keep it, check it and put it to work again, whichever agent the next person uses. Models can be replaced and skills can be retired. What the organization has learned must keep adding up.

## How it works

<img src="docs/media/loop-en.jpg" width="100%" alt="Four steps in a loop. Share: you choose what is worth keeping, read exactly what will be sent, and confirm it. Verify: a colleague who did not write it tries it on new work. Reuse: the next person asks their own agent and finds the version that fits. Improve: results and mistakes come back as evidence for a better version.">

An example, with made-up people. Lin has a good way to answer a customer complaint and keeps it for the organization: only the method, without the customer's name or the chat. Chen, who had no part in it, tries it on another complaint and approves it. When Zhou has to answer a complaint, Zhou's own agent finds the method and writes the answer with it. The customer wants a refund, which the method does not cover, so Zhou adds that, and a colleague checks it again.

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

> *Keep the way I just answered this complaint for everyone. Show me what you will send first.*
>
> *See if we have a method for complaints, and help me answer this customer.*
>
> *This customer wants a refund, and the method does not cover that. Add it.*

Some steps are yours alone: inviting and removing people, accepting proposals, checking and approving, exports, licenses, who may open something restricted, and which version is recommended. You do them on the page [Waiting for you](https://api.a2a.fun/do), whichever agent you use, and on a phone too. Your agent gives you the link. Like the website, these pages are in 20 languages, 18 of them [translations that no native speaker has read yet](docs/limits.md). Without an invitation you can create an organization on the page that opens when you connect. If you were invited, open the link you were sent, join there, then connect your agent. Only the [A2A Companion](adapters/) in Claude Code or Codex hands restricted content to your agent, and a few rare steps, such as closing an organization, still need it.

## What an organization keeps

| Kind | An example |
|---|---|
| **Facts and knowledge** | Which price list is in use now, who confirmed it and since when |
| **Production skills** | How to write a quotation customers understand: what comes first, what comes last, and a finished example |
| **Workflows** | From order to delivery: who confirms each step, and where to go back to when something is wrong |
| **Judgment and taste** | Which poster can be published, with one that was approved and one that was sent back |
| **Success stories** | A new shop that opened smoothly: what went right, and what size of shop it suits |
| **Failures** | Why a delivery went to the wrong address, and how to avoid it now |
| **Decisions and strategy** | Why we stopped giving discounts, and when to think again |
| **Business data and results** | How much rework the new way saved, and where the numbers come from |
| **Relationships and resources** | Which supplier can take an urgent order, and until when we may use it; never passwords or keys |
| **Learning and improvement** | Which rule changed after an order was missed, and whether it got better |

The examples are made up. These assets refer to each other by exact version. When a fact changes, the methods that depend on it are marked for another look.

## What it stands on

- **Your agent stays yours.** No new workspace, no proxy in front of your model, no reading of your conversations.
- **Your content leaves only with you.** Sharing, granting access and exporting run only after you have read them on a page and confirmed. Short texts about work you did, such as feedback, a problem, a follow-up, a note on a check or a trial result, are shown to you word for word in the chat and sent after your yes there. If you allow automatic lookup, your agent also sends the kind of work and similar short facts, never conversations, files or code. You can switch it off at any time.
- **People decide.** Nobody can verify their own work, and no model can stand in for a person's review.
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
