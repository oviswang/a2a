# A2A.FUN

让团队把工作里积累的方法存下来、审过、再给别人用。每个人继续用自己的智能体（Claude Code、Codex 等），A2A.FUN 只收到本人确认要分享的内容。

- 十类内容：知识、技能、流程、判断标准、成功案例、失败样本、决定、结果、资源、改进提案。
- 组织之间互相隔离；每个会话只属于一个组织。
- 分享、授权、导出等操作，要本人在网页上看过并确认才会执行。
- 审核、适配、采用和业务结果分开记录；没有证据就显示“未知”。

一个 Node 22 服务，一个 PostgreSQL 16 数据库，一个私有对象存储。

## 本机运行

需要 Node 22.18 以上和 PostgreSQL 16 的命令（`initdb`、`pg_ctl`；备份演练和测试还要 `pg_dump`、`pg_restore`）。

跑测试另外需要：

- `python3`，用来和参照程序核对结果。
- Playwright 和它的 Chromium，用来检查官网页面：`npm install --no-save playwright && npx playwright install chromium`。没有它，官网测试会失败。确实不检查页面时，设 `SKIP_BROWSER=1`，这些测试会标为跳过；`make acceptance` 不把跳过算作通过。

```bash
npm ci
make seed-demo          # 启动本机临时数据库，写入虚构的演示组织
cp .env.example .env    # 把 DATABASE_URL 填成 bash scripts/pg-local.sh start 打印的地址
make dev                # http://127.0.0.1:8787，可直接选演示人员登录，只有本机能访问
```

打开 `http://127.0.0.1:8787` 可以看到要填进智能体的服务地址。网页只负责登录、授权和确认，其余操作都在智能体里说。演示人员中，`mei` 是“工作室”的所有者，`lin` 和 `zhou` 是成员。

智能体接入见 `adapters/claude/README.md` 和 `adapters/codex/README.md`。

## 核对和还原导出包

所有者导出并下载后，可以断网核对。整包摘要显示在下载页上，`export_status` 也会返回。

```bash
node tools/verify-export.mjs <导出包.zip> <组织编号> --receipt <整包摘要>
node tools/restore-export.mjs <导出包.zip> <组织编号> <新文件夹> --receipt <整包摘要>
```

还原只得到只读的内容和目录，不包含账号和权限。

## 命令

| 命令 | 作用 |
|---|---|
| `make dev` | 启动本机服务 |
| `make migrate` | 升级数据库结构 |
| `make seed-demo` | 写入演示组织 |
| `make test` | 类型检查、依赖核查和全部测试 |
| `make test-isolation` | 只跑组织隔离、权限和接口安全 |
| `make test-clients` | 只跑智能体接入 |
| `make typecheck`、`make check-deps` | 类型检查；依赖的许可证与外部连接 |
| `make acceptance` | 逐条验收，结果追加到 `reports/acceptance.csv` |
| `make verify-export` | 用两套程序独立核对示例导出包 |
| `make backup-demo` | 备份与恢复演练，使用临时数据库 |
| `make rollback-demo` | 回退演练，使用临时数据库 |
| `make site` | 生成官网到 `dist/site` |

## 目录

| 位置 | 内容 |
|---|---|
| `apps/service/` | 网络入口：MCP、HTTP、登录授权、确认页面 |
| `packages/domain/` | 业务规则。所有操作都经过 `core/execute.ts` |
| `packages/companion-core/`、`adapters/` | 装在个人电脑上的部分 |
| `packages/contracts/` | 双方共用的格式和内容检查 |
| `connectors/loomore/` | 业务系统的只读映射，目前只连本机 |
| `db/migrations/` | 数据库结构，只增不改 |
| `site/`、`public/` | 官网 |
| `scripts/`、`tools/` | 运维命令；脱离服务也能核对和还原导出包的工具 |
| `reference/` | V9.1 验收基线，只读 |
| `reports/` | 差距、各阶段报告、证据和决策。先看 `reports/decision.md` |

## 文档

- [架构与规则](docs/ARCHITECTURE.md)（英文，改代码前先读）
- [部署手册](docs/deploy.md)
- [个人端说明](docs/companion.md)
- 配置项：[.env.example](.env.example)

## 已经验证与尚未验证

已在本机用虚构数据验证。最新逐条结果由 `make acceptance` 写入 `reports/acceptance-latest.csv`，其中 `BLOCKED` 和 `NOT_RUN` 都不算通过。

尚未验证：

- 没有部署过。Render、R2、Google 登录都没有在真实账号上运行。
- 没有真人用自己的 Claude Code、Codex 或 Muse 账号走完全程。各客户端的实测范围见 `reports/client-matrix.csv`。
- 没有真实团队的试点数据，不能说明它提高了效率或质量。
- 没有做过压力测试，也没有外部安全审计。

已知限制：

- 请求额度记在单个进程的内存里，只能运行一个实例。
- 存储用量约每小时统计一次，所以组织可能短暂超出上限。
- 本机上的恶意程序可以冒充个人端请求“每次会话单独选择”的授权。网页会说明后果并要求本人选择，但不能识别它。
- 发起确认后、过期前（默认 10 分钟），如果授权或许可只是自然到期，确认页仍会显示此前的预览；主动撤销则立即隐藏。
- 组织注销到期后，内容由运营方删除，目前没有现成脚本。
- 从备份恢复后，备份之后被移除的成员和撤销的授权会重新出现。因此恢复后只有所有者能进入，核对完再由所有者开放。做法见部署手册第六节。

## 旧版游戏

原来的多人游戏已下线，最后版本在提交 `e34cf03`。**官网必须继续在 `/sw.js` 提供 `public/sw.js`**：它负责清除老访客浏览器里的旧程序和缓存。删掉后，这些人会一直看到旧游戏。构建时会检查它是否还在。
