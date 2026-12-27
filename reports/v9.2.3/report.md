# V9.2.3 报告：组织一起学习

数字来自提交 `781f8ed`，2026-12-27，本机，虚构数据，由没有参与开发的检查者复跑；开发一方自己跑的会注明。没有真人用过这些功能。基线、整套测试和旧版个人端的数字只写一次，在 reports/v9.2.2/report.md。

| | |
|---|---|
| 最后的提交 | `781f8ed`，没有发布 |
| 旧流程，`ORG_LEARNING=off` 时整套集成测试 | 1,170 项通过，1 项按设计跳过（关闭时不说明依据有争议）。单元 255 项、客户端 213 项也通过，由开发一方运行 |
| 两个开关的四种组合 | 通过，56 步全部符合 |
| 旧版服务（`12f5421`、`9719cac`）在新数据库上 | 两个版本都能放到新数据库上再换回来，`5e4c4c7` 和现在线上的 `23dbee5` 也是。`9719cac` 自己的集成测试 482 项通过 478 项，`23dbee5` 494 项通过 490 项，同样 4 项没过，都不是产品的错。`12f5421` 自己的整套测试没有在 `781f8ed` 的结构上跑（NOT_RUN） |
| 三张登记表的核对，`node scripts/pilot-check.ts` | 没有错误。试点表和后续表是空的，所以结论是 BLOCKED，不给比例 |

新增的动作由 `ORG_LEARNING` 控制，发布时是关着的，由运营者决定何时打开。

## 每项改动

| 改动 | 主要文件 | 测试 | 结果 | 受阻 | 风险 | 怎样退回 |
|---|---|---|---|---|---|---|
| B0 权限对照：九种身份、四种进入方式 | tests/integration/org-learning-rights.test.ts | tests/integration/org-learning-rights.test.ts、tests/integration/identity-isolation.test.ts | 通过，66 项（781f8ed） | 无 | 无 | 不涉及，只有测试 |
| B0 开关 | packages/domain/core/stop.ts、apps/service/config.ts | tests/integration/org-learning-switch.test.ts、tests/integration/service.test.ts | 通过，24 项（781f8ed） | 托管平台上没有演练过 | 无 | 它就是退回的办法 |
| B1 没有方法时留下问题 | packages/domain/questions.ts、packages/domain/ops/questions.ts、db/migrations/044_questions.up.sql | tests/integration/questions.test.ts、tests/integration/question-pages.test.ts | 通过，40 项（781f8ed） | 无 | 人少时仍可能猜到是谁问的；Codex 有一次没先给本人看原文就送去预览 | `ORG_LEARNING=off`。有人留下过问题后，044 不能退 |
| B2 读方法时附上反例、标准和更窄的条件 | packages/domain/assets/beside.ts | tests/integration/beside.test.ts | 通过，12 项（781f8ed） | 无 | 每次读取多一次查询；多出的文字会占用智能体的上下文 | `ORG_LEARNING=off` |
| B2 依据有争议时说明 | packages/domain/assets/caution.ts、packages/domain/assets/conflicts.ts | tests/integration/conflict-told.test.ts | 通过，6 项（781f8ed） | 无 | 看不到另一方的人也会知道有争议，这是有意的 | 撤回这项改动；开关只关掉 `on_hold` |
| B3 作者姓名 | packages/domain/access.ts | tests/integration/org-learning-rights.test.ts、tests/integration/review-blind.test.ts | 通过，70 项（781f8ed） | 无 | 有人不愿意署名就不分享。共享前会写明 | 由所有者决定。2026-12-26 决定：能查看的成员看得到是谁写的；留下问题的人不显示 |
| B4 修订回到报告人和旧工作 | packages/domain/ops/learning.ts、db/migrations/045_closings.up.sql | tests/integration/correction-returns.test.ts、tests/integration/learning-loop.test.ts | 通过，27 项（781f8ed） | 无 | 只有登记过的使用才列得出来 | `ORG_LEARNING=off`。有问题重新打开过或登记过复查后，045 不能退 |
| B4 手机页面 | apps/service/pages/questions.ts | tests/integration/question-pages.test.ts | 通过，17 项（781f8ed） | 没有在真手机上试过 | 无 | 撤回这项改动 |
| B5 交接演练 | reports/v9.2.3/handover-rehearsal.md | tests/integration/synthetic-pilot-scenarios.test.ts，全部是虚构 | 通过，9 项（781f8ed） | 真人交接 | 无 | 不涉及，没有新建功能 |
| B6 登记表的核对 | scripts/pilot-check.ts | tests/unit/pilot-check.test.ts | 通过，9 项（781f8ed） | 真实登记 | 空表只说受阻，不给比例 | 不涉及 |

## 设计、已实现、实测有效，分开看

| 目标 | 设计 | 已实现 | 真实使用证明有效 |
|---|---|---|---|
| 没有方法时，问题有人答 | 完成 | 完成 | 没有 |
| 用方法时带着它的反例和标准 | 完成 | 完成 | 没有。真实模型的虚构对话里，两个客户端各 5 题做对 4 题 |
| 修订回到报告人和旧工作 | 完成 | 完成 | 没有 |
| 许可只停受影响的一部分 | 完成 | 完成 | 没有。只有虚构演练 |
| 换人后接着做 | 完成，不新建功能 | 用现有功能 | 没有。只有虚构演练 |
| 组织因此少犯同样的错 | 完成 | 能登记和计算 | 没有。没有任何数据 |

## 两个场景的虚构演练

在 tests/integration/synthetic-pilot-scenarios.test.ts，每一项的名称都写着 SYNTHETIC，做事的“人”是测试程序。

- **字幕**：只凭目标找到旧版，三个样本里答错一个，报告；另一人留下问题并得到答复；修订版由别人检查、所有者批准；第二天三个样本都对，旧交付被列出来再看一次；没有回执就不说已接受。
- **有许可限制的素材**：换一个市场时，只停下受限的音乐；许可过期的图片不出现；另一个客户端、另一个人得到同样的答案，另一个组织什么都得不到；许可中途撤销，下一次询问时才停；换人后按交接单继续。

它们证明规则、权限和提示按写的那样工作。它们不证明真人觉得自然、智能体选得对，或省了时间。在 `781f8ed` 上 9 项全部通过，记录见 reports/evidence/org-learning.txt。

## 还受阻的

- DELTA-11、12、21、22、27、28：需要真人、获准素材、独立验收人、真实许可和回执。

## 真实模型做虚构任务

在 `781f8ed` 上，每题一次，不是验收。记录见 reports/v9.2.2/model-probe.json 的 `s-claude` 和 `s-codex`。

- **留下问题**：Claude Code 5 题全对，Codex 5 题对 4 题。本人想留下问题时，两个客户端都找得到这个功能。Codex 在 ask-04 没有先在对话里给本人看原文，就把文字送进了确认页的预览；没有提交。
- **方法旁边的反例和标准**：两个客户端都是 5 题对 4 题。beside-03 都多问了一个问题。
- **不请自来地提起**：没有合适方法的 20 题，两个客户端都安静。
- **旧工作再看一次**：没有用真实模型测过（NOT_RUN）。

## 有一条不符合

DELTA-15 记为 FAIL。更新之前就开着的对话，如果客户端严格核对格式，会拒绝四种回答：查看能力的方法、查看自己的贡献、登记检查、接受邀请。登记检查其实已经记下；接受邀请没有完成。新开一个对话就好。服务改不了这件事，docs/deploy.md 第五节写了发布时要请大家新开对话。

逐项状态见 reports/v9.2.3/acceptance_delta.csv：28 条里，19 条本机通过，1 条不符合，6 条受阻，2 条没有做（自愿署名）。受阻的 6 条另有虚构演练，写成 `-local` 的行，全部通过，不能代替真人。

差距和处理见 reports/v9.2.3/gaps.csv。

## 怎样退回

把 `ORG_LEARNING` 改成 `off` 并重新部署。不用退代码，也不用退数据库结构，什么都不删除。退到 044 之前的代码不是好办法：旧代码看不到成员留下的问题，有人离开时也不会撤回它们。步骤见 docs/deploy.md 第七节。
