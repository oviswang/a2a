# A2A Companion for Claude Code

[English](README.md)

安装后什么都不会发生，直到你开口、在授权页面同意自动查找，或在某个项目里明确启用提醒。

## 会处理什么

| | 默认 | 开启后 |
|---|---|---|
| 查找与提交 | 你开口才做。查找词直接发出；要写入的内容先在本机给你看全文，或在安全页面由你确认后才生效 | 同左 |
| 自动查找 | 关 | 在授权页面勾选一次即可。开始工作时用任务类别查一次本次会话选定的组织，真正用了某个方法后登记采用；只发送任务类别、语言等简短信息、方法版本和一个简短的任务名，不再逐次询问。新会话还没有选组织时，会用一句话问你一次用哪个 |
| 项目提醒 | 关 | 仅当前项目、仅选了组织的会话：登记过的检查是否通过、文件改动次数、一轮结束 |
| 不会读取 | 对话记录、提示、源码、命令输出、环境变量、其他会话 | 同左 |
| 可能发给谁 | 无 | 只有你本次选定的组织。提醒本身不发送任何内容 |

## 安装

需要 git 和 Node.js 18 以上。先取得仓库的一份副本并打包，再从本机目录安装：

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
node packages/companion-core/package.mjs            # 生成 dist/companion
claude plugin marketplace add ./dist/companion
claude plugin install a2a-companion@a2a-fun --config service_url=https://api.a2a.fun/mcp
```

只有组织自己运行服务时，才换成它给你的地址，以 `/mcp` 结尾。

只想试一次：`claude --plugin-dir ./dist/companion/a2a-companion`。

然后说“登录 A2A”“用某某组织”。被邀请的人在授权页面就能接受邀请，不用另外操作。要启用提醒，说“在这个项目启用 A2A 提醒，检查是 npm test”。

客户端的这个版本还没有在你这种电脑上检查过时（目前的记录来自 linux-x64，macOS 和 Windows 请先检查一次），登录会保留，智能体会告诉你一次原因和检查命令。见 [docs/companion.md](../../docs/companion.md) 的“客户端更新以后，或换到没有检查过的电脑”。

A2A Companion 自己的提问、命令行和登录完成后显示的网页只有中文和英文：以你登录时浏览器的语言为准，登录之前以电脑的语言为准，其他语言一律用英文。服务的网页有 20 种语言。

每次会话开始时，它会查看客户端自己的连接列表（你的设置和这个项目的设置），只找通向 A2A.FUN 的那一条。如果有，智能体只告诉你一次。两条可以都留，同一项工作只查一次。

以前手工添加时用了 `a2a` 这个名字的，可以继续使用。网站上的直接连接也叫这个名字，所以添加它之前，请先在当时添加的那个目录里删除旧的：`claude mcp remove a2a -s local`。还想保留 A2A Companion 的，再按下文用 `a2a-companion` 这个名字添加一次。

## 不用事件扩展

在 Claude Code 里停用本插件的 hooks（设置 `disableAllHooks`），或只登记 MCP：

```bash
claude mcp add a2a-companion -e A2A_SERVICE_URL=https://api.a2a.fun/mcp -- node <dist/companion/a2a-companion/companion 的绝对路径>/bin/a2a-companion.mjs mcp --client claude_code
```

查找、预览、提交都照常可用，只是不会感知本地行为。请自己说“整理这条经验”。

## 暂停与卸载

- 暂停：说“暂停 A2A”。立即停止提醒和外发。
- 只关闭自动查找：说“不要再自动查找”，立即生效，暂停或断网时也一样。也可以打开服务地址下的 `/connections` 页面，在那里关闭、重新开启或断开某个客户端。
- 关闭某个项目的提醒：在该项目运行 `node <插件目录>/companion/bin/a2a-companion.mjs disable`。
- 卸载：先说“删除 A2A 的所有本机内容”（退出登录并清空草稿、队列、缓存、确认和凭据），再运行 `claude plugin uninstall a2a-companion@a2a-fun`。
- 也可以在终端运行 `node <插件目录>/companion/bin/a2a-companion.mjs uninstall`。它会清理试用和安装留下的每个目录，并逐个列出结果。
- 只在界面里“停用”插件时不会有程序运行，因此不会自动清理；请先说“删除 A2A 的所有本机内容”。
- 已经共享的内容不受影响。组织另行授权的正式归档也不受影响。
