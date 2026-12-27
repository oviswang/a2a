# A2A Companion for Codex

[English](README.md)

默认个人空间。不登录、不启用提醒时，不会连接网络。

## 安装

需要 git 和 Node.js 18 以上。先取得仓库的一份副本并打包：

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
node packages/companion-core/package.mjs            # 生成 dist/companion
```

把 `dist/companion/codex` 放到固定位置，下面记作 `<COMPANION>`（用绝对路径，指向其中的 `companion` 目录）。

```bash
codex mcp add a2a-companion --env A2A_SERVICE_URL=https://api.a2a.fun/mcp --env A2A_RUNTIME=local_cli -- node <COMPANION>/bin/a2a-companion.mjs mcp --client codex
```

只有组织自己运行服务时，才换成它给你的地址，以 `/mcp` 结尾。

也可以把 `config.toml` 的内容抄进 `~/.codex/config.toml`。

- `A2A_RUNTIME=local_cli` 只用于本机终端。Codex 不会告诉 A2A Companion 自己是终端、编辑器还是云端；编辑器和云端没有验证过，请不要写这一项，它会改用单组织受限模式。
- 第一次登录后请新开一次会话。Codex 0.180.0 只在启动时读取工具列表。

到这里就是“仅 MCP”用法：可以查找、预览和提交，不感知本地行为。

客户端的这个版本还没有在你这种电脑上检查过时（目前的记录来自 linux-x64，macOS 和 Windows 请先检查一次），登录会保留，智能体会告诉你一次原因和检查命令。见 [docs/companion.md](../../docs/companion.md) 的“客户端更新以后，或换到没有检查过的电脑”。

A2A Companion 自己的提问、命令行和登录完成后显示的网页只有中文和英文：以你登录时浏览器的语言为准，登录之前以电脑的语言为准，其他语言一律用英文。服务的网页有 20 种语言。

每次会话开始时，它会查看客户端自己的连接列表（你的设置和这个项目的设置），只找通向 A2A.FUN 的那一条。如果有，智能体只告诉你一次。两条可以都留，同一项工作只查一次。

以前用 `a2a` 这个名字添加的，可以继续使用。网站上的直接连接也叫这个名字，添加时会不作提示地换掉旧的。所以添加之前请先运行 `codex mcp remove a2a`，再按上文重新添加 A2A Companion。

## 可选：自动查找

授权页面上有一个不预先勾选的选项“工作时自动查找这个组织的方法”。勾选一次后，Codex 开始工作时会用任务类别查一次本次会话选定的组织，真正用了某个方法后登记采用，不再逐次询问。新会话还没有选组织时，会用一句话问你一次用哪个。只发送任务类别、语言等简短信息、方法版本和一个简短的任务名，不发送对话、文件和代码。要关闭，说“不要再自动查找”，或打开服务地址下的 `/connections` 页面。要重新开启，只能在那个页面。

## 可选：项目提醒

1. 把 `hooks.json` 里的 `<COMPANION>` 换成绝对路径，存为 `~/.codex/hooks.json`；已有该文件时把两段合并进去。
2. 重新打开 Codex，在“Hooks need review”里核对命令后信任。没有信任时它们不会运行。
3. 在项目里说“启用 A2A 提醒，检查名叫 unit，命令是 npm test”，并按提示同意：放得下的在对话框里问，放不下的给出一条命令，在你自己的终端看完整内容并决定。
4. 之后让 Codex 用 `node <COMPANION>/bin/a2a-companion.mjs check unit` 运行这项检查。

第 4 步是必要的：Codex 的事件里，成功和失败的命令长得一样，区别只在命令输出里，而 A2A Companion 不读输出。`check` 只记录是否通过。

会处理的事件：命令结束（只看是否为 `check <名称>`）、文件改动（只计次数）、一轮结束。只在启用过的项目、且选了组织的会话里处理，不会自动发给任何人。

## 暂停与卸载

- 暂停：说“暂停 A2A”。
- 卸载：

```bash
node <COMPANION>/bin/a2a-companion.mjs uninstall --client codex   # 退出登录并清空本机内容
codex mcp remove a2a-companion
```

再从 `~/.codex/hooks.json` 删去两段，最后删除 `<COMPANION>`。已经共享的内容和组织另行授权的正式归档不受影响。
