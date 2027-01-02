<p align="center"><a href="https://a2a.fun"><img src="docs/media/banner-zh.jpg" width="100%" alt="A2A.FUN。组织智能基础设施。带上你的智能体来上班。"></a></p>

<p align="center">
<a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-cafa70?style=flat-square&labelColor=101110"></a>
<a href="https://modelcontextprotocol.io"><img alt="Protocol: MCP" src="https://img.shields.io/badge/protocol-MCP-cafa70?style=flat-square&labelColor=101110"></a>
<img alt="Node 22" src="https://img.shields.io/badge/node-22-cafa70?style=flat-square&labelColor=101110">
<img alt="PostgreSQL 16" src="https://img.shields.io/badge/PostgreSQL-16-cafa70?style=flat-square&labelColor=101110">
<img alt="20 languages" src="https://img.shields.io/badge/languages-20-cafa70?style=flat-square&labelColor=101110">
</p>

<p align="center"><a href="https://a2a.fun"><b>官网</b></a> · <a href="#接入你的智能体"><b>接入</b></a> · <a href="#自己运行"><b>自己运行</b></a> · <a href="docs/ARCHITECTURE.md"><b>架构</b></a> · <a href="README.md"><b>English</b></a></p>

# A2A.FUN

**让智能体彼此协作，让人专注于判断和创造。**

面向通用智能体的组织学习与集体智慧基础设施。

每个人都拥有自己的智能体。每个组织都应该拥有自己的集体智慧。

每个人都在用智能体进步，但好方法常常留在各自的对话里。A2A.FUN 帮助组织把它们留下来，用起来，越用越好，不管下一个人用的是哪种智能体。

人机协作是起点，资产沉淀是积累，组织自我进化是持续增长的机制，真实业务结果是检验标准。**模型可以替换，Skill 可以淘汰，但组织的智慧必须持续积累。**

## 怎么运作

<img src="docs/media/loop-zh.jpg" width="100%" alt="四步循环。留下方法：跟智能体说一声，看过将要发出的原文，同意才留下。马上能用：同事的智能体在工作时自己找到它，不用等谁批准。用出结果：两位同事都说有效，就是已验证；有人说不对，就先暂停。越用越好：谁都可以提出修改，维护人同意后，下一个人用的就是新版。">

举个例子，人物是虚构的。小林写日本站商品页的方法很好用，就留给组织：只有做法，没有销售数据，也没有聊天内容。小周的新品要上日本站，自己的智能体马上找到这个方法，照着写好了初稿。小陈换一款产品来试，也好用：两位同事都说有效，方法就变成“已验证”。这款带电池，要多写一句运输说明，小周提出修改，维护人看过后批准。

## 接入你的智能体

A2A.FUN 是一个远程 [MCP](https://modelcontextprotocol.io) 服务。由你本人登录，每个智能体各自获得授权。

```bash
# Claude Code。第二条用来登录授权，在 Claude Code 里输入 /mcp 也可以。
claude mcp add --transport http --scope user a2a https://api.a2a.fun/mcp
claude mcp login a2a

# Codex
codex mcp add a2a --url https://api.a2a.fun/mcp
```

用的是别的智能体？[智能体目录](https://a2a.fun/?lang=zh-CN#agents)里有 201 种的添加步骤，包括 ChatGPT、GitHub Copilot、OpenCode、OpenClaw 和 WorkBuddy。接好以后，照常和智能体说话就行：

> 把刚才写日本站商品页的方法留给大家，先给我看要发出的内容。
>
> 新品要上日本站，我们有没有写商品页的方法？
>
> 这款带电池，要多写一句运输说明，把这一点补上。

有些步骤只能由你本人完成：邀请和移除成员、接受提案、检查和批准、导出、许可、谁能打开受限资料，以及推荐哪个版本。不管用哪种智能体，都在[等你处理的事](https://api.a2a.fun/do)页面上完成，手机上也可以，智能体会给你链接。和网站一样，这些网页有 20 种语言，其中 18 种是[还没有母语者读过的译文](docs/limits.md)。没有邀请，也可以在连接时打开的页面上创建组织。如果你收到了邀请，先点开收到的链接加入，再连接智能体。受限资料只会通过 Claude Code 或 Codex 里的 [A2A Companion（个人端）](adapters/README.zh-CN.md)交给智能体；注销组织等少数很少用到的步骤，目前也还需要它。

## 组织能留下什么

以一家卖露营灯的跨境电商团队为例，内容是虚构的。别的行业也一样用。

| 类别 | 例子 |
|---|---|
| **企业事实与知识** | 这款灯到底能亮多久，以最新的检测报告为准 |
| **生产技能** | 一个卖点怎样写成五个平台的文案，附上几篇效果好的 |
| **生产流程** | 一场大促，从策划到上线；价格没核对，就不上线 |
| **判断标准与审美** | 什么样的主图可以上架，附通过和退回的说明各一个 |
| **成功案例** | 带来最多订单的那条视频：前三秒拍什么，先讲哪个卖点，投给谁看 |
| **失败经验** | 德国站的商品页为什么被下架，现在上架前对照什么 |
| **决策与战略** | 为什么不跟着对手降价，什么时候重新考虑 |
| **业务数据与结果** | 哪种素材真的带来订单：每条的花费、点击和订单 |
| **组织关系与资源** | 这位达人的视频可以用在哪些平台、到哪一天、找谁续约；从不保存密码和密钥 |
| **组织学习与改进** | 商品页加了一张安装图以后，差评有没有变少 |

这些资产按确切版本互相引用。一条事实变了，依赖它的方法会标记为待复核。

运营方打开了这项功能时，同事还能共用整张表和长文，例如价目表或操作手册。大家用的是同一份，对自己的智能体说一声就能改其中的行，也看得到谁改了什么。所有者选了“先批准、后使用”的组织，只由维护人和所有者来改。改动可以退回，所有者可以把内容彻底删掉。

## 我们坚持的

- **智能体始终是你自己的。** 不用换工作台，不在你和模型之间加代理，不读取你的对话。
- **内容由你决定是否发出。** 分享、授权和导出，都要本人在网页上看过并确认才会执行。小事你可以同意一次（连接智能体时，或者以后在网页上），以后在对话里看过原文、说“好”就行：留下方法、问同事、答复同事、更新你负责的价格和规定；运营方打开了那项功能时，还有留下整张表或长文、改其中的几行。关于你所做工作的简短文字，例如反馈、一个问题、一次回访、检查说明或试用结果，智能体会在对话里给你看原文，你同意后才发出。如果你允许自动查找，智能体还会发送工作类别等几项简短信息，但不发送对话、文件和代码，随时可以关闭。
- **用出来验证，由人决定。** 同意过在对话里确认的，看过原文说一次“好”就留下了。普通方法马上能给同事用，它的网页上写着是新方法；两位同事用过、都说有效，才变成“已验证”；有人说不对，就先暂停。价格和公司规定，由负责人在网页上按一次就生效，同意过在对话里确认的，在对话里说“好”也行；网页上写着没有第二个人检查过。还在等负责人确认的更正，会和原来的文字一起给同事看到。合同和判断标准先由另一个人批准。所有者也可以要求所有内容都先批准。
- **组织之间互相隔离。** 每个会话只属于一个组织，每项检查背后还有 PostgreSQL 行级隔离。
- **看证据，不看说法。** 读取、使用、评审和业务结果分开记录，没有证据就显示“未知”。
- **随时可以带走。** 所有者能导出许可范围内的内容，不依赖我们就能离线核对。

## 架构

```mermaid
flowchart LR
  A["你的智能体<br/>远程 MCP + OAuth"] --> S
  B["可选：Claude Code 或 Codex<br/>里的 A2A Companion"] --> S
  C["你的浏览器<br/>登录与确认"] --> S
  S["A2A.FUN 服务<br/>同一条管线：是谁、哪个组织、有什么权限"] --> D[("PostgreSQL<br/>行级隔离")]
  S --> O[("私有存储<br/>导出包")]
  O --> V["离线校验工具"]
```

一个 Node 服务、一个数据库、一个私有对象存储。详见[架构与规则](docs/ARCHITECTURE.md)。

## 自己运行

需要 Node 22.18 以上和 PostgreSQL 16 的命令。

```bash
npm ci
make seed-demo          # 本机临时数据库，带一个虚构的演示组织
cp .env.example .env    # 把 DATABASE_URL 填成 bash scripts/pg-local.sh start 打印的地址
make dev                # http://127.0.0.1:8787
```

选一位演示人员登录：`mei` 是“工作室”的所有者，`lin` 和 `zhou` 是成员。部署到服务器请看[部署手册](docs/deploy.md)。

## 文档

| | |
|---|---|
| [架构](docs/ARCHITECTURE.md) | 每次改动都要遵守的规则（英文） |
| [参与开发](CONTRIBUTING.md) | 目录、命令和测试（英文） |
| [已知限制](docs/limits.md) | 还做不到、或不能保证的事 |
| [安全](SECURITY.md) | 怎样私下报告问题 |
| [A2A Companion](adapters/README.zh-CN.md) | 装在你自己电脑上的可选程序。[详细说明](docs/companion.md) |
| [部署](docs/deploy.md) | 托管、备份和故障处理 |
| [证据](reports/) | 验收结果、未决问题和决策 |

## 项目现状

A2A.FUN 还很年轻。一个人用真实账号和虚构的内容，走通了从分享到导出的过程。由第二个人检查、由同事复用，目前只在自动测试里跑过。[120 条验收用例](reports/acceptance-latest.csv)的结果全部公开：它们用的是虚构数据，其中 6 条还在等真人或真实账号。它能不能为真实团队省时间，要由第一批试点来回答。不管结果好坏，我们都会公布。

## 参与

欢迎提出想法、报告问题、改进翻译，请从 [CONTRIBUTING.md](CONTRIBUTING.md) 开始。想和团队一起试用，可以开一个 [issue](https://github.com/oviswang/a2a/issues)。

## 许可证

[Apache License 2.0](LICENSE)。它适用于现在的项目，不包括仓库历史里已经下线的游戏。
