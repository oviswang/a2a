<p align="center"><a href="https://a2a.fun"><img src="site/media/og.jpg" width="640" alt="白色折纸拼成的 A2A 标志"></a></p>

<h1 align="center">A2A.FUN</h1>

<p align="center"><strong>组织智能基础设施</strong><br>
Organizational Intelligence Infrastructure</p>

<p align="center">带上你的智能体来上班。<br>
一个人进步，整个组织都有机会进步。</p>

<p align="center"><a href="https://a2a.fun">a2a.fun</a> · <a href="README.md">English</a> · 简体中文</p>

面向通用智能体的组织学习与集体智慧基础设施。

每个人都拥有自己的智能体。每个组织都应该拥有自己的集体智慧。

人机协作是起点，资产沉淀是积累，组织自我进化是持续增长的机制，真实业务结果是检验标准。模型可以替换，Skill 可以淘汰，但组织的智慧必须持续积累。

## 它做什么

一位同事在 Claude Code 里摸索出更好的字幕检查方法。本人选定要分享的部分，看过将要发出的全文，再确认。维护人接纳，另一位没有参与的人复验，它就成为一个版本。下周，另一位同事在自己的智能体（比如 Codex）里做同样的工作，智能体会找到这个版本，连同它的适用条件和出过的错。

- **继续用自己的智能体。** 通过 [MCP](https://modelcontextprotocol.io) 接入，不用另学一个工作台。
- **十类内容：** 知识、技能、流程、判断标准、成功案例、失败样本、决定、结果、资源、改进提案。
- **只有你选定的内容会离开你的电脑。** 分享、授权、导出等敏感操作，要本人在网页上看过并确认才会执行。
- **组织之间互相隔离。** 每个会话只属于一个组织，每项检查背后还有 PostgreSQL 行级隔离。
- **看证据，不看说法。** 审核、采用和业务结果分开记录；没有证据就显示“未知”。
- **可以带走。** 所有者能导出许可范围内的内容，并在断网时核对。

## 现在的状态

早期试运行，还没有对外开放。

| | |
|---|---|
| 官网 | 已上线 [a2a.fun](https://a2a.fun)，有 20 种语言，并列出 71 种智能体各自的接入方法，其中 2 种真实连接过，其余按官方资料整理。登录和确认页面有中文和英文 |
| 服务 | 试运行中。一位真人用真实账号完成过登录、分享、接纳和导出，内容是虚构的（2026-12-25） |
| 验收 | 120 条中有 114 条在本机用虚构数据通过，其余 6 条需要真人或真实账号，标为 `BLOCKED` |
| 还不能证明的 | 它能省时间或提高质量。没有真实团队用过，也没有做过压力测试和外部安全审计 |

逐条结果见 [`reports/acceptance-latest.csv`](reports/acceptance-latest.csv)，决策和理由见 [`reports/decision.md`](reports/decision.md)。

## 在本机试用

需要 Node 22.18 以上和 PostgreSQL 16 的命令（`initdb`、`pg_ctl`；测试还要 `pg_dump`、`pg_restore`）。

```bash
npm ci
make seed-demo          # 启动本机临时数据库，写入虚构的演示组织
cp .env.example .env    # 把 DATABASE_URL 填成 bash scripts/pg-local.sh start 打印的地址
make dev                # http://127.0.0.1:8787，只有本机能访问
```

打开 `http://127.0.0.1:8787` 可以看到要填进智能体的服务地址，并选一位演示人员登录：`mei` 是“工作室”的所有者，`lin` 和 `zhou` 是成员。网页只负责登录和确认，其余操作都对智能体说。

接入智能体见 [`adapters/claude`](adapters/claude/README.md) 和 [`adapters/codex`](adapters/codex/README.md)。

## 怎么搭的

一个 Node 22 服务，一个 PostgreSQL 16 数据库，一个私有对象存储。

```
Claude Code / Codex ── 个人端（在你的电脑上） ──┐
其他支持远程 MCP 的客户端 ─────────────────────┤→ 服务 → 权限检查 → PostgreSQL
登录和确认页面 ── 你的浏览器 ──────────────────┘
```

| 位置 | 内容 |
|---|---|
| `apps/service/` | 网络入口：MCP、HTTP、登录授权、确认页面 |
| `packages/domain/` | 业务规则。所有操作都经过 `core/execute.ts` |
| `packages/companion-core/`、`adapters/` | 装在个人电脑上的部分 |
| `packages/contracts/` | 双方共用的格式和内容检查 |
| `connectors/loomore/` | 业务系统的只读映射，目前只连本机 |
| `db/migrations/` | 数据库结构，只增不改 |
| `site/`、`public/` | 官网，各语言的文字在 `site/locales/` |
| `scripts/`、`tools/` | 运维命令；脱离服务也能核对导出包的工具 |
| `reference/` | V9.1 验收基线，只读 |
| `reports/` | 证据、差距和决策 |

改代码前先读[架构与规则](docs/ARCHITECTURE.md)（英文）。另有[部署手册](docs/deploy.md)、[个人端说明](docs/companion.md)和[配置项](.env.example)。

## 命令

| 命令 | 作用 |
|---|---|
| `make dev` | 启动本机服务 |
| `make migrate`、`make seed-demo` | 升级数据库结构；写入演示组织 |
| `make test` | 类型检查、依赖核查和全部测试 |
| `make test-isolation`、`make test-clients` | 只跑隔离和权限；只跑智能体接入 |
| `make acceptance` | 逐条验收 |
| `make verify-export` | 用两套程序独立核对示例导出包 |
| `make backup-demo`、`make rollback-demo` | 在临时数据库上演练恢复和回退 |
| `make site` | 生成官网到 `dist/site` |

测试还需要 `python3`，检查官网页面需要 Playwright 和 Chromium：`npm install --no-save playwright && npx playwright install chromium`。确实不检查页面时，设 `SKIP_BROWSER=1`；跳过的测试不算通过。

断网核对和还原导出包：

```bash
node tools/verify-export.mjs <导出包.zip> <组织编号> --receipt <整包摘要>
node tools/restore-export.mjs <导出包.zip> <组织编号> <新文件夹> --receipt <整包摘要>
```

## 已知限制

- 请求额度记在单个进程的内存里，只能运行一个实例。
- 存储用量约每小时统计一次，组织可能短暂超出上限。
- 你电脑上的恶意程序可以冒充个人端请求授权。网页会说明后果并由你决定，但不能识别它。
- 组织注销后，内容由运营方手动删除。
- 从备份恢复后，备份之后移除的成员和撤销的授权会重新出现，所以核对完之前只有所有者能进入。
- 服务给智能体的消息和个人端自己的提示只有中文。智能体通常会用你的语言回答。

## 参与

欢迎在 [issues](https://github.com/oviswang/a2a/issues) 报告问题和提建议。不要在里面放真实客户资料、令牌或个人信息。安全问题请[私下报告](SECURITY.md)。改进翻译是很好的第一步：编辑 `site/locales/` 里的一个文件，再运行 `make site`。提交的贡献按下面的许可证发布。

## 许可证

[Apache License 2.0](LICENSE)。保留版权和许可声明，就可以使用、修改和分发，也可以商用。

许可证只覆盖现在的项目，不包括已下线的旧游戏和它的音乐、模型、图片。那些内容只留在本仓库的历史记录里。

---

原来的多人游戏已下线，最后版本在提交 `e34cf03`。官网必须继续在 `/sw.js` 提供 `public/sw.js`：它负责清除老访客浏览器里的旧游戏。
