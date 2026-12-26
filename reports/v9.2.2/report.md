# V9.2.2 报告：用自己的智能体加入，用上组织的方法

**草稿。** 写着“待填（最后一轮）”的地方，由没有参与开发的人在最后一次提交上复跑后填写。没有填的不算结果。

| | |
|---|---|
| 比较的基线 | `5e4c4c7`（任务书给出的）和线上版本 `9719cac` |
| 最后的提交 | 待填（最后一轮） |
| 类型检查、依赖检查 | 待填（最后一轮） |
| 单元和集成测试 | 待填（最后一轮） |
| 客户端和网站测试 | 待填（最后一轮） |
| 回退演练、备份演练 | 待填（最后一轮） |
| 旧版 A2A Companion（个人端）0.2.0、0.3.0、0.4.0 | 待填（最后一轮） |
| 容器镜像 | 待填（最后一轮） |

没有部署过。测试全部用虚构的人物和内容，在本机完成。

## 每项改动

“结果”只写这一轮在最后提交上看到的，以前的通过不算。测试命令是 `node --test` 加上“测试”一栏的文件。

| 改动 | 主要文件 | 测试 | 结果 | 受阻 | 风险 | 怎样退回 |
|---|---|---|---|---|---|---|
| 加入：邀请页、授权页、重新连接 | packages/domain/joining.ts、packages/domain/connect.ts、apps/service/pages/join.ts | tests/integration/connect.test.ts、tests/integration/joining.test.ts、tests/integration/connection-lasts.test.ts | 待填（最后一轮） | 真人走一遍 | 换组织后，旧对话里还有以前读到的内容，服务清除不了 | 撤回这项改动，或只退代码 |
| 找方法：类别名、限时、没有结果时安静 | packages/domain/assets/find.ts、packages/domain/assets/rank.ts、packages/domain/lookup.ts | tests/integration/right-method.test.ts、tests/integration/lookup-limits.test.ts、tests/integration/search-quality.test.ts | 待填（最后一轮） | 60 道陌生任务的盲测 | 类别名超过 60 个、又没有共同的词时，仍可能找不到 | 撤回这项改动 |
| 精简工具目录 | apps/service/tools.ts、apps/service/mcp.ts | tests/unit/tools.test.ts、tests/clients/mcp-http.test.ts | 待填（最后一轮） | 真人比较 | 智能体选错工具 | `TOOL_LIST=full`，不用退代码 |
| 一次写完共享，说明缺什么 | packages/domain/assets/share.ts、packages/contracts/kinds.ts | tests/integration/assets-share.test.ts、tests/integration/first-method.test.ts | 待填（最后一轮） | 无 | 无 | 撤回这项改动 |
| 本人的网页：处理、检查、导出、许可、授权、推荐 | apps/service/pages/act.ts、apps/service/pages/keeping.ts、packages/domain/act.ts、packages/domain/keeping.ts | tests/integration/do-pages.test.ts、tests/integration/do-attacks.test.ts、tests/integration/keeping-pages.test.ts、tests/clients/do-pages.test.ts | 待填（最后一轮） | 没有在真手机上试过 | 还有少数操作只能用个人端 | 撤回这项改动；个人端的做法照旧 |
| 停止和离开：这次不要、关自动查找、断开、退出 | packages/domain/keepers.ts、apps/service/pages/people.ts | tests/integration/people.test.ts、tests/integration/attention.test.ts | 待填（最后一轮） | 无 | 0.4.0 之前的个人端说“全部关闭”时只关自己 | 撤回这项改动 |
| 多种连接方式合起来像一个产品 | apps/service/agents.ts、site/agents.json、db/migrations/046_ways.up.sql | tests/integration/ways-together.test.ts、tests/clients/ways-together.test.mjs、tests/clients/same-answers.test.ts | 待填（最后一轮） | 需要各家的真实账号和设备 | 服务启动时要读 site/agents.json；一小时内两件同名的工作会只算一次 | 只退代码；046 也可以退回 |
| 网站：各种智能体的添加步骤 | site/agents.json、scripts/build-site.ts | tests/clients/site.test.ts、tests/clients/join-page.test.ts、tests/clients/site-languages.test.ts、tests/unit/site-build.test.ts | 待填（最后一轮） | 翻译没有母语者读过 | 步骤随各家更新而过时 | 网站退回上一次部署，和服务一起 |
| A2A Companion 0.4.1，给已经在用的人 | packages/companion-core/ | tests/unit/companion.test.mjs、tests/clients/companion.test.mjs、tests/clients/companion-upgrade.test.mjs、tests/clients/companion-service.test.mjs | 待填（最后一轮） | macOS 和 Windows 没有试过 | 无 | 不更新即可，旧版继续能用 |
| 方法从甲到乙再到丙 | packages/domain/ops/identity.ts、packages/domain/receipts.ts | tests/integration/relay.test.ts，全部是虚构 | 待填（最后一轮） | 两位真人，见 reports/handoff.md | 虚构演练不能说明真人会这样用 | 不涉及 |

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

记录在 reports/v9.2.2/model-probe.json，共 10 组，每题只做一次。做法见 scripts/trigger-probe/README.md。它们早于 V9.2.3 的改动，不能说明今天的提交。冻结的盲测：待填（最后一轮）。

## 还受阻的

- 两位真人用自己的账号和不同客户端走完一遍，做法见 reports/v9.2.2/trial-guide.md。
- 获准使用的素材、独立验收人、真实业务回执。
- 上架审核、真实手机、macOS 和 Windows。

逐项状态见 reports/v9.2.2/acceptance.csv 和 reports/v9.2.2/acceptance-by-client.csv，由最后一轮填写：待填（最后一轮）。

## 和验收用例不一致的地方

- N06 写的是占位内容可以存为草稿、不能接纳；现在服务在预览时就拒绝占位内容，不存任何东西，只有用 A2A Companion 的人能把它留在自己电脑上，不能接纳这一点不变。

## 怎样退回

发布和退回的步骤见 docs/deploy.md 第五、七、八节。先改开关，再退代码，最后才退数据库结构。
