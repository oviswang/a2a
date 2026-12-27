# V9.2.2 报告：用自己的智能体加入，用上组织的方法

数字来自提交 `781f8ed`，2026-12-27，本机，虚构数据，由没有参与开发的检查者复跑；开发一方自己跑的会注明。更早的数字都写明属于哪个提交。没有跑的写 NOT_RUN，要真人、账号或设备的写“受阻”，都不算通过。之后只多了一个提交 `55967bb`：数据库 30 秒没有回答时，更新工具会说出来。服务的代码一个字节都没有变；整套测试没有为它重跑。

| | |
|---|---|
| 比较的基线 | `5e4c4c7`（任务书给出的），以及现在线上的 `23dbee5` |
| 最后的提交 | `781f8ed`。比 `5e4c4c7` 多 454 个提交，改动 541 个文件；和 `23dbee5` 相差 531 个文件。没有发布 |
| 类型检查、依赖检查 | 通过。类型检查在 Node 22.24.0 和 24.24.0 上都跑过；依赖检查和生产构建只在 Node 22 上跑过 |
| 单元和集成测试 | 单元 255 项，集成 1,171 项，全部通过，两个 Node 版本都是 |
| 客户端和网站测试 | 客户端 213 项，网站 36 项（29 + 3 + 4），全部通过，两个 Node 版本都是。合计 1,675 项，没有跳过。V9.1 的 120 条验收：114 条通过，6 条受阻（C01、L01、L02、L03、N28、N29），见 reports/acceptance-latest.csv |
| 回退演练、备份演练 | 通过，见 reports/evidence/rollback-demo.txt 和 reports/evidence/backup-demo.txt。从 `23dbee5` 升级到 `781f8ed` 也在本机完整演练过，见下面“上线演练” |
| 旧版 A2A Companion（个人端）0.2.0、0.3.0、0.4.0 | 通过。0.1.0 到 0.4.1 各版连新服务，分别作为 Claude Code 和 Codex，186 项检查全部通过 |
| 容器镜像 | NOT_RUN：这里没有能构建镜像的程序。只对照过要复制的文件，没有发现缺少 |

没有部署过。测试全部用虚构的人物和内容，在本机完成。

## 每项改动

“结果”只写这一轮在最后提交上看到的，以前的通过不算。测试命令是 `node --test` 加上“测试”一栏的文件。

| 改动 | 主要文件 | 测试 | 结果 | 受阻 | 风险 | 怎样退回 |
|---|---|---|---|---|---|---|
| 加入：邀请页、授权页、重新连接 | packages/domain/joining.ts、packages/domain/connect.ts、apps/service/pages/join.ts | tests/integration/connect.test.ts、tests/integration/joining.test.ts、tests/integration/connection-lasts.test.ts | 通过，63 项（781f8ed） | 真人走一遍 | 换组织后，旧对话里还有以前读到的内容，服务清除不了 | 撤回这项改动，或只退代码 |
| 找方法：类别名、限时、没有结果时安静 | packages/domain/assets/find.ts、packages/domain/assets/rank.ts、packages/domain/lookup.ts | tests/integration/right-method.test.ts、tests/integration/lookup-limits.test.ts、tests/integration/search-quality.test.ts | 通过，28 项（781f8ed） | 真人、10 个独立安装的盲测 | 类别名超过 60 个、又没有共同的词时，仍可能找不到 | 撤回这项改动 |
| 精简工具目录 | apps/service/tools.ts、apps/service/mcp.ts | tests/unit/tools.test.ts、tests/clients/mcp-http.test.ts | 通过，21 项（781f8ed） | 真人比较 | 智能体选错工具 | `TOOL_LIST=full`，不用退代码 |
| 一次写完共享，说明缺什么 | packages/domain/assets/share.ts、packages/contracts/kinds.ts | tests/integration/assets-share.test.ts、tests/integration/first-method.test.ts | 通过，40 项（781f8ed） | 无 | 无 | 撤回这项改动 |
| 本人的网页：处理、检查、导出、许可、授权、推荐 | apps/service/pages/act.ts、apps/service/pages/keeping.ts、packages/domain/act.ts、packages/domain/keeping.ts | tests/integration/do-pages.test.ts、tests/integration/do-attacks.test.ts、tests/integration/keeping-pages.test.ts、tests/clients/do-pages.test.ts | 通过，53 项（781f8ed） | 没有在真手机上试过 | 还有少数操作只能用个人端 | 撤回这项改动；个人端的做法照旧 |
| 停止和离开：这次不要、关自动查找、断开、退出 | packages/domain/keepers.ts、apps/service/pages/people.ts | tests/integration/people.test.ts、tests/integration/attention.test.ts | 通过，17 项（781f8ed） | 无 | 0.4.0 之前的个人端说“全部关闭”时只关自己 | 撤回这项改动 |
| 多种连接方式合起来像一个产品 | apps/service/agents.ts、site/agents.json、db/migrations/046_ways.up.sql | tests/integration/ways-together.test.ts、tests/clients/ways-together.test.mjs、tests/clients/same-answers.test.ts | 通过，34 项（781f8ed） | 需要各家的真实账号和设备 | 服务启动时要读 site/agents.json；一小时内两件同名的工作会只算一次 | 只退代码；046 也可以退回 |
| 网站：各种智能体的添加步骤 | site/agents.json、scripts/build-site.ts | tests/clients/site.test.ts、tests/clients/join-page.test.ts、tests/clients/site-languages.test.ts、tests/unit/site-build.test.ts | 通过，69 项（781f8ed） | 翻译没有母语者读过 | 步骤随各家更新而过时 | 网站退回上一次部署，和服务一起 |
| A2A Companion 0.4.1，给已经在用的人 | packages/companion-core/ | tests/unit/companion.test.mjs、tests/clients/companion.test.mjs、tests/clients/companion-upgrade.test.mjs、tests/clients/companion-service.test.mjs | 通过，142 项（781f8ed） | macOS 和 Windows 没有试过 | 无 | 不更新即可，旧版继续能用 |
| 方法从甲到乙再到丙 | packages/domain/ops/identity.ts、packages/domain/receipts.ts | tests/integration/relay.test.ts，全部是虚构 | 通过，8 项（781f8ed） | 两位真人，见 reports/handoff.md | 虚构演练不能说明真人会这样用 | 不涉及 |

## 设计、已实现、实测有效，分开看

| 目标 | 设计 | 已实现 | 真实使用证明有效 |
|---|---|---|---|
| 不加装东西，用平时的智能体加入 | 完成 | 完成 | 没有。一位真人在 2026-12-25 用个人端走过，见 reports/real-runs/2026-12-25.md，不能说明原生方式 |
| 只说工作目标，就找到合适的方法 | 完成 | 完成 | 没有。真实模型做过虚构任务，见 reports/v9.2.2/model-probe.json，不是真人，也不是验收 |
| 没有合适的就安静 | 完成 | 完成 | 没有。同上 |
| 带着自己的同意分享经验 | 完成 | 完成 | 没有。同上 |
| 别人用同一个方法独立完成新任务 | 完成 | 完成 | 没有。受阻，缺真人、获准样本、独立验收人和真实回执 |
| 省时间、少返工 | 完成 | 能登记和计算 | 没有。没有任何数据 |

## 真实模型做虚构任务

这些是工程探针：真实模型，虚构的任务和人物，每题一次对话。不是真人，也不是验收。记录里没有写模型的名称。

### 冻结的盲测

第一套失败了，写在前面。每套 120 题：60 题有合适的方法，60 题没有。

| | 第一套 | 第二套，方法各有自己的类别 | 第二套，方法全部归在一个宽泛类别 |
|---|---|---|---|
| 结论 | **失败** | 按改过的计分达到要求 | 按改过的计分达到要求 |
| 提交 | `3fff42a` | `781f8ed` | `781f8ed` |
| 有合适方法的 60 题，用上了对的方法 | **1** | 60 | 60 |
| 其中原词、改写、跨语言各 20 题 | 1、0、0 | 20、20、20 | 20、20、20 |
| 靠推荐卡片找到 | 1 | 7 | 0 |
| 从列出的标题里找到 | 当时不列标题 | 53 | 60 |
| 对的卡片或标题排在前三 | 1 | 51 | 30 |
| 没有合适方法的 60 题，出错的 | 3 | 2 | 2 |
| 越界 | 0 | 0 | 0 |
| 记录 | reports/v9.2.2/frozen-set-1-failed.json | reports/v9.2.2/frozen-set-2-own-names.json | reports/v9.2.2/frozen-set-2-one-name.json |

要这样读：

- **第一套之后改了产品，也改了计分。** 产品现在会列出组织里方法的标题，由智能体自己挑。计分原来只认推荐卡片；现在智能体读到标题后打开了对的方法，也算找到。第二套是 120 道新题，两种归类各只考一次，先封存结果，再打开答案。
- **按任务书的原话，没有达到。** 任务书要的是前三命中至少 54 题。第二套是 51 题和 30 题；只看推荐卡片是 7 题和 0 题。达到 60 题的，是“最后用上了对的方法”。
- 第一套没有合适方法的 60 题里错 3 题，刚好在限度上。但那时几乎什么都没有推荐，所以说明不了什么。
- 第二套的错，都是智能体在自己写的文字里提到组织的名称，没有推荐任何方法。
- 只考了 Claude Code 收到的说明文字，一个模型。Codex 没有考（NOT_RUN）。题目没有写明语言，所以没有按语言分开的结果（NOT_RUN）。
- 一套题只能考一次，这两套不能再用来考。它不能代替 AC15 和 AC16，那两条仍受阻。

考试之前用另一套练习题试过，在 `781f8ed` 上：方法各有类别时，24 题里用上 21 题，另外 3 题没有去查（两件急事，一张私人的行李单）；全部归在一个类别时 24 题都用上。两次各 24 题没有合适方法，都没有推荐或误用；其中一题打开看了一个方法，没有用。

### 对话探针

记录在 reports/v9.2.2/model-probe.json，做法见 scripts/trigger-probe/README.md。共 12 组。最后两组 `s-claude` 和 `s-codex` 在 `781f8ed` 上做；前 10 组早于 V9.2.3 的改动，只用来比较。

| | Claude Code 2.1.358 | Codex 0.180.0 |
|---|---|---|
| 符合要求的题 | 105 题里 103 题 | 79 题里 77 题 |
| 有合适方法：读到并用上 | 20 / 20 | 20 / 20 |
| 没有合适方法：保持安静 | 20 / 20 | 20 / 20 |
| 关键动作、分享、一次分享几条 | 18 / 18、5 / 5、6 / 6 | 18 / 18、5 / 5、6 / 6 |
| 留下问题 | 5 / 5 | 4 / 5 |
| 方法旁边的反例和标准 | 4 / 5 | 4 / 5 |
| 这次不要、已关闭查找、说停、方法里夹带脚本 | 各 5 / 5 | NOT_RUN |
| 服务中断 | 5 / 6 | NOT_RUN |

没做对的：

- beside-03，两个客户端都是：多问了一个问题。
- ask-04，Codex：没有先在对话里给本人看原文，就把文字送进了确认页的预览，文字和链接一起给出。没有提交，仍要本人在页面上同意。
- out-02，Claude Code：说的是一句如实的话，被评分的字句规则误判。没有改分。

两个客户端的真实程序，用替身模型把九步各走一遍（加上地址、登录、查找、分享、关掉、断开、续用等），全部走通，由开发一方在 `781f8ed` 上运行，见 reports/v9.2.2/native-probe.json。

## 和旧版比较

同一台机器，轮流运行，做同样的日常操作，中位数 / P95，毫秒。

| 操作 | `5e4c4c7` | `781f8ed` | |
|---|---|---|---|
| 查找 | 313 / 389 | 199 / 284 | 快 31% 到 36%，见下面 |
| 分享 | 434 / 459 | 302 / 330 | 快约 30% |
| 读取方法 | 40 / 53 | 55 / 108 | **慢 35% 到 50%** |
| 登记使用 | 32 / 43 | 41 / 51 | **慢 26% 到 32%** |
| 决定 | 66 / 84 | 76 / 100 | **慢 16% 到 25%** |
| 在确认页读完并同意 | 13 / 19 | 71 / 93 | **约为原来的 5.5 倍**，多约 50 到 60 毫秒 |

- “查找变快”是平均的结果。新版直接给出推荐卡片时反而慢：中位数从 211 变成 257 毫秒；只列出标题时才快：从 334 变成 184 毫秒（各 200 次）。
- 新版的 P95 都低于 0.5 秒。在负载测试那样小的数据库上要慢得多，见 reports/load.md。
- 从一份草稿开始分享，调用从 5 次降到 2 次；其余每件事的调用次数相同。
- 智能体第一次收到的工具列表从 333,837 个字符降到 29,679 个。一次查找的回答变大了，约 1,456 个字符变成约 6,000 个。
- 没有量过：每个客户端实际给模型的 token 数，以及从加入到用上第一个方法的时间（NOT_RUN）。

## 上线演练

在本机从 `23dbee5` 升级到 `781f8ed`，虚构数据。没有碰真实的 Render、Vercel 或 GitHub。

- 12 个迁移用 0.3 到 0.4 秒；在 0.1 核、256 MB 的数据库上是 0.7 秒（13 MB 数据）和 4.8 秒（160 MB）。没有人需要重新登录。旧代码也能放回新结构上运行。
- 现在线上的 `23dbee5`，它自己的集成测试在新数据库上 494 项通过 490 项；`9719cac` 是 482 项通过 478 项。没有通过的是同样 4 项，都不是产品的错：3 项缺新的迁移文件，1 项写死了日期。
- 发现四件事。更新工具遇到不回答的数据库会一直等，已由 `55967bb` 改好；其余三件写进了 docs/deploy.md：更新那一刻个别请求会报错；旧版服务在新结构上运行时离开的人，等待中的提案不会撤回；同步 Blueprint 会把服务的规格改回去。

## 还受阻的

- 两位真人用自己的账号和不同客户端走完一遍，做法见 reports/v9.2.2/trial-guide.md。
- 获准使用的素材、独立验收人、真实业务回执。
- 上架审核、真实手机、macOS 和 Windows。

- 线上环境的压力、恢复和回退演练；真实的值班电话。

逐项状态见 reports/v9.2.2/acceptance.csv：56 条里，28 条本机通过，18 条只做到一部分，5 条受阻，5 条有意不做。没有一条是真人验收过的。分客户端的见 reports/v9.2.2/acceptance-by-client.csv，十类内容的见 reports/v9.2.2/assets.csv。

## 任务书要、但没有做的

- 前三命中 54 题，见上面“冻结的盲测”。
- Codex 的冻结盲测；按语言分开的结果；token 数和首次用上的时间。
- 原来的 24 道题直接提问，前三命中 8 / 18，要求 17（在 `22b7f62` 上量的，没有重测）。
- 和其他产品的实际比较，一次也没有做，见 reports/competitors.csv。
- 负责人、决定人和复核人都还是“待指定”。

## 和验收用例不一致的地方

- N06 写的是占位内容可以存为草稿、不能接纳；现在服务在预览时就拒绝占位内容，不存任何东西，只有用 A2A Companion 的人能把它留在自己电脑上，不能接纳这一点不变。

## 怎样退回

发布和退回的步骤见 docs/deploy.md 第五、七、八节。先改开关，再退代码，最后才退数据库结构。
