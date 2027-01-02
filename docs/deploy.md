# 部署手册

方案：服务和数据库放在 Render 新加坡，导出包放在 Cloudflare R2，官网继续放在 Vercel。

**这份手册在真实的 Render、R2 和 Google 账号上执行过一次（2026-12-25），用于试运行。** 真实环境里没有做过备份恢复、回退和压力测试。本机验证过的是：服务用普通登录名启动、迁移、备份与恢复（`make backup-demo`）、回退（`make rollback-demo`）、替身对象存储和替身登录服务。标有“待核实”的地方，第一次执行时要实际确认并改写本文。

## 两个数据库登录名

| 登录名 | 谁用 | 能做什么 |
|---|---|---|
| 主人 `a2a_admin` | 只有操作人，在自己电脑上 | 拥有所有表：改结构、备份、建服务登录名 |
| 服务 `a2a_service` | 正在运行的服务 | 只能切换到 `a2a_app`，受行级隔离约束，不拥有任何表 |

主人的连接串绝不放进服务的环境变量。服务若发现自己的登录名是超级用户、能绕过行级隔离，或拥有任何一张表，会拒绝启动；数据库缺少迁移时也会拒绝启动。

## 只有手机时

第一节的 `OAUTH_JWKS`、第三节第 3、4 步，以及需要 A2A Companion（个人端）的操作，可以在 Google Cloud Shell（网页命令行）里完成。脚本会检查连接串、加上加密参数，并把结果换成内部主机名；机密只写进临时文件，不显示在屏幕上：

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
bash scripts/operator.sh keys     # 得到 OAUTH_JWKS
bash scripts/operator.sh db       # 建表，得到服务用的 DATABASE_URL
bash scripts/operator.sh upgrade  # 发布新版服务之前，更新数据库结构
bash scripts/operator.sh reviews  # 只读：哪些批准需要重新独立评审，只显示数量和编号
bash scripts/operator.sh after-restore   # 恢复以后、服务使用新库之前：关上所有旧入口，再逐个核对所有者，见第六节
bash scripts/operator.sh forget-reports  # 按时间点恢复以后用：清空大家写给 A2A.FUN 团队的反馈文字，见第六节
bash scripts/operator.sh claude   # 启动带 A2A Companion 的 Claude Code，用来做还没有网页的少数步骤，例如注销还有其他成员的组织
```

`claude` 只装验证过的 Claude Code 版本，都放在主目录里，断开后再运行同一条命令就能继续。A2A.FUN 同意授权后，手机会显示无法访问 `127.0.0.1`，这是正常的：把地址栏里的完整地址粘贴回命令行。信任文件夹和本机批准的画面要用方向键；手机键盘没有时，在 Cloud Shell 点 **+** 开第二个窗口，运行 `bash ~/a2a/scripts/operator.sh down`（还有 `up`、`left`、`right`、`enter`、`esc`），就会在 Claude Code 里按下那个键。要发送内容时，它会先停下来：在第二个窗口运行 `bash ~/a2a/scripts/operator.sh allow`，看完整内容，输入“同意”，再回去说“继续”。要清理时，说“删除 A2A 的所有本机内容”，再运行 `claude auth logout`，最后删掉 `~/.a2a-claude`、`~/.a2a-companion`、`~/a2a-work`。

2026-12-25 在真实的 Cloud Shell 和安卓手机上走通过：两次登录、选择组织、新建许可、接受提案、导出、从 R2 下载，离线校验与回执一致。内容是虚构的，只有一个人参与。邀请成员没有在这条路上试过；`allow` 是这次之后改的，只在本机测过。

`render.yaml` 没有写数据库的规格，Render 新建时用最小档 `0.1c-256mb`，只够几个人试运行，而且慢：在本机按这个规格测，读取和搜索常常超过 1 秒，约 20 人同时用就到头了，见 `reports/load.md`；正式使用前在 Render 升级到 `0.5c-1g`（约 80 人），之后同步 Blueprint 不会改它。硬盘是 15 GB，按 GB 计费，只能加大不能缩小；**用到 70% 就加大**，不要等满：满了以后服务不能写入。Render 的数据库页面能看到已用多少，每周做备份时看一眼；加大以后，把 `render.yaml` 里的 `diskSizeGB` 改成同样的数。

## 一、准备密钥

在操作人的电脑上，进入要发布的那个提交，运行 `npm ci`。密钥直接存进密码管理器，不发聊天、不进仓库。

| 变量 | 怎么得到 |
|---|---|
| `OAUTH_JWKS` | `node scripts/make-jwks.ts`，整行复制。这是签名私钥 |
| `COOKIE_KEYS`、`CONNECTOR_MASTER_KEY` | `render.yaml` 让 Render 自动生成，每项至少 32 个字符 |
| `DATABASE_URL` | 第三步由 `scripts/service-login.ts` 生成 |
| `OIDC_*` | 第二步的登录服务 |
| `OBJECT_STORE*` | 第二步的 R2 |
| `ORG_CREATION` | 不是密钥，但必须填，见下 |
| `TOOL_LIST`、`ORG_LEARNING`、`PLATFORM_FEEDBACK`、`KEEP_DOCUMENTS` | 不是密钥，已写在 `render.yaml` 里，见下 |
| `TEAM_EMAILS` | 不是密钥，但只在 Render 里手动填，不写进仓库，见下 |
| `TRUST_PROXY_HOPS` | 不是密钥，已写在 `render.yaml` 里（Render 上是 `2`），不填服务就不启动，只接受 0 到 5。怎样核对见第四节 |

**决定谁能创建组织。** `ORG_CREATION` 没有默认值，不填服务就不启动：

- `open`：任何能登录的人都能创建。
- `closed`：谁都不能创建，只能受邀加入。
- 名单：用逗号分开的邮箱或整个域名，例如 `mei@公司域名,公司域名`。只核对登录服务验证过的邮箱。不要填公共邮箱的域名，那等于对所有人开放。

试运行时先填运营者和试点负责人的邮箱，对外开放时改成 `open`。每人最多创建 `MAX_ORGS_PER_PERSON` 个组织，默认 5 个。`ORG_STORAGE_MB` 按组织计算，所以没有这个上限，一个人可以靠多建组织绕过它。改了以后要重新部署，已有的组织不受影响。

**决定客户端看到哪些工具。** `TOOL_LIST` 没有默认值，不填服务就不启动。它只管没有 A2A Companion 的客户端，也只改变列出什么，不改变能调用什么，权限不变：

- `full`：列出全部工具，和以前一样。
- `short`：只列十几个日常工具，其余由 3 个查找和运行工具带路。每条消息要带的文字少很多。`render.yaml` 里现在是这个值：真实模型做同样 30 道虚构任务，两种列法都全部选对，见 `reports/v9.2.2/model-probe.json` 里的 `e-new` 和 `f-newfull`。没有真人试过。

要改回去，把它改成 `full` 并重新部署。改了以后，客户端重新连接或新开对话才会换成新的列表。只改这一项、不换服务版本时，旧列表里的工具照样能用；换成新版服务时，打开着的对话要重新开始，见第五节。服务已经在运行、又不是由 Blueprint 更新时，先在 Render 的 Environment 里加上这一项再部署，否则新版本不启动，旧的部署继续运行。

**决定是否开放组织学习的新增功能。** `ORG_LEARNING` 也没有默认值，只能填 `on` 或 `off`，不填或写错服务就不启动。`render.yaml` 里现在是 `on`，是运营者决定打开的。要停用，`render.yaml` 和 Render 的 Environment 两处都改成 `off`；只改网页上的，下一次同步 Blueprint 会把它重新打开。归它管的有四件：

- 给组织留下问题，以及维护人接手、追问、答复、合并这些问题。
- 读一个方法时，旁边附上的一个反例、一条验收标准和范围更窄的部分；查找时说明哪个方法因依据有争议在等裁定。
- 提出修改时，在预览里标明反例会附在新版本旁边。
- 有了修订之后，列出本人登记过的旧工作并登记复查结果。

关着的时候：

- `off`：只停新增的动作，智能体和网页都会说明“这项功能目前关闭，这次没有执行”。开关之前准备好、还没有执行的，也不再执行；预览里的文字到期后由每分钟一次的清理删除：提问和分享等 24 小时，其他确认默认 10 分钟。
- 照常：加入组织、查找、阅读、共享、反馈、撤回、撤权、退出和导出。已经留下的问题，本人仍能查看和撤回，维护人仍能查看、清除和放回。什么都不会因此删除。权限检查不变。
- 改回 `on` 并重新部署，就恢复原样。

写在 `render.yaml` 里要带引号，不然 `on` 和 `off` 会被读成“是”和“否”。服务已经在运行时，同样要先在 Render 的 Environment 里加上这一项再部署。

**决定能不能共用整张表和长文。** `KEEP_DOCUMENTS` 填 `on` 或 `off`。不填就是 `off`，填别的值服务不启动。`render.yaml` 里现在是 `off`，由运营者决定何时打开。

- `on`：成员可以把整张表或长文留给同事，每位同事都能改其中的行，改动写着是谁改的，90 天内可以退回。所有者选了“先批准、后使用”的组织，只有维护人和所有者能留下和修改。
- `off`：不能再留下或修改，智能体也不会听说有这项功能。已经留下的照常可以读、下载、停用，也会随组织导出；所有者仍然可以在它的网页上彻底删掉内容。什么都不会因此删除。

打开的顺序：先执行迁移 `061_documents`，再部署这一版，开关保持 `off`；确认 `/readyz` 正常以后，把 Render 的 Environment 里和 `render.yaml` 里的都改成 `on`，重新部署。写在文件里要带引号。

要退回：先把两处都改回 `off` 并重新部署，这通常就够了。确实要退代码时，部署上一版就行，不用退结构：上一版不认识这两张表，只列出名字和用途，读不到里面的内容，换回新版以后都还在。只要留过一份，包括已经删掉内容的，`061` 就不能连结构一起退，会直接报错。

上一版把它们当成普通的一条知识。退回期间请告诉同事：编号以 `doc_` 开头的，不要更正，也不要说“不对”。否则会多出一个新版本盖住整张表，或者把它暂停。换回新版以后，用 `psql "$MIGRATE_DATABASE_URL"` 执行下面整段。它只列出，不改动，一行都没有就不用管：

```sql
-- shared tables and long texts that the earlier release corrected or held
BEGIN;
ALTER TABLE asset_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE asset_texts NO FORCE ROW LEVEL SECURITY;
SELECT v.org_id, v.asset_id||'@'||v.revision AS ref, v.held_at FROM asset_versions v JOIN asset_texts t USING (org_id, asset_id)
WHERE v.status='verified' AND (v.revision>1 OR v.held_at IS NOT NULL) ORDER BY 1, 2;
ROLLBACK;
```

- `ref` 以 `@2` 或更大的数结尾：请维护人对自己的智能体说，停用这个版本，用回 `@1`（`suspend_version`，`go_back_to` 填 `@1`）。整张表就回来了，改动记录也在。如果 `@1` 一直没有停用，就只停用 `@2`，不填 `go_back_to`。
- `held_at` 有时间：请维护人处理那条“不对”，然后恢复使用（`resume_held_version`）。

退回期间不要删除账号，等换回新版再做，或者在**新版**的代码目录运行 `delete-account`：旧版的命令不认识改动记录，会留下这个人的编号。

**决定是否接受大家给 A2A.FUN 团队的反馈。** 成员可以让自己的智能体写一份给 A2A.FUN 团队的反馈，本人在网页上看过全文并确认才送出。每周怎样处理，见 [feedback-week.md](feedback-week.md)。两项设置：

- `PLATFORM_FEEDBACK`：`on` 或 `off`。不填就是 `off`，填别的值服务不启动。`render.yaml` 里现在是 `on`。填 `on` 而 `TEAM_EMAILS` 是空的，服务也不启动，因为那样没有人能看到寄来的反馈。写在文件里要带引号。
- `TEAM_EMAILS`：谁能看到并答复。填完整的邮箱，用逗号分开，不能只填域名。不填就没有团队的页面，`/do` 上也没有那条链接。写法不对时服务不启动，日志只说是哪一项，不显示填了什么。

填哪个邮箱：

- 要和登录 A2A.FUN 时 Google 显示的邮箱一样。请用 `@gmail.com` 的邮箱，或你自己域名下的邮箱，并一直打开这个 Google 账号的两步验证：谁能登录它，谁就能看到并答复全部反馈。
- 填好并部署后，用这个账号打开 `https://api.a2a.fun/do`，打开“设置和记录”，里面应有“给 A2A.FUN 团队的反馈”。**没有这条链接，就是邮箱和登录用的不一样**，服务不会报错，请和 Google 显示的逐字核对。换另一个账号，没有这条链接，直接打开 `/do/team` 也只会说没有这个页面。
- 有人离开团队时，把他的邮箱删掉并重新部署。只移除组织成员的身份没有用。

`off` 只停止送出新的反馈，已经准备好、还没有确认的也送不出去。本人仍能查看、再试和撤回，团队仍能查看和答复。权限和其他功能不变。

## 二、登录服务和对象存储

**登录服务**（以 Google 为例，其他支持 OpenID Connect 的服务同理）

1. 在 Google Cloud 控制台配置同意屏幕，再创建“Web 应用”类型的 OAuth 客户端。
2. 回调地址只填 `https://api.a2a.fun/login/callback`。
3. 填写 `OIDC_ISSUER=https://accounts.google.com`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`。
4. 同意屏幕若停在“测试”状态，只有名单里的人能登录。

登录只证明这个人是谁，不会让他自动进入任何组织。更换登录服务后，同一个人会变成新账号，所以要在有真实用户之前定好。

**Cloudflare R2**

1. 新建一个私有存储桶，例如 `a2a-exports`。不要开公开访问，也不要绑定公开域名。
2. 新建 API 令牌：权限为“对象读写”，范围**只选这一个存储桶**。
3. 填写 `OBJECT_STORE=https://<账户 ID>.r2.cloudflarestorage.com/a2a-exports`、`OBJECT_STORE_KEY_ID`、`OBJECT_STORE_SECRET`。`OBJECT_STORE_REGION` 不填，默认 `auto`。
4. 加一条生命周期规则，3 天后删除对象。它只是保险，服务自己会在到期后删除。

## 三、第一次发布

顺序不能换：先有数据库结构和服务登录名，服务才能启动。

1. 在 Render 用仓库里的 `render.yaml` 创建 Blueprint，填入上面的密钥。`DATABASE_URL` 先填 `pending`。服务的第一次启动会失败，这是预期的。
2. 在数据库页面的访问控制里，临时加入操作人电脑的出口 IP。
3. 复制数据库的外部连接串，在操作人电脑上运行：

   ```bash
   read -rs MIGRATE_DATABASE_URL && export MIGRATE_DATABASE_URL   # 粘贴后回车，不留在命令历史里
   node scripts/migrate.ts up
   node scripts/migrate.ts status        # 每一行都应是 applied
   node scripts/service-login.ts         # 只显示一次服务的连接串
   ```

   - 粘贴时在外部连接串末尾加上 `?sslmode=require`。不加就是不加密的连接，要求加密的数据库会拒绝。迁移和备份都会核对服务器证书；备份工具需要 PostgreSQL 16 或更新的 `pg_dump`。证书由私有机构签发时，再加上 `&sslrootcert=<证书文件>`。运行时会显示一段 `SECURITY WARNING`，说的是以后版本的变化。
   - 证书校验失败时先核对主机名，不要关闭校验。
   - 如果 `migrate.ts` 提示无权创建或授予角色，说明 Render 的主人登录名没有 `CREATEROLE`（待核实）。到这里就停下：迁移和服务登录名都需要这个权限，要先请 Render 开通，或换一个允许的 PostgreSQL 16。
4. 把打印出的连接串里的主机名换成 Render 显示的**内部**主机名，去掉末尾的 `?sslmode=require`（内部主机名能否通过证书校验待核实），填入 `DATABASE_URL`。
5. 移除第 2 步加入的 IP，执行 `unset MIGRATE_DATABASE_URL`。
6. 绑定域名：`render.yaml` 已登记 `api.a2a.fun`。在 Render 的域名页查看提示，到域名的 DNS 处添加 CNAME，等证书签发。`a2a.fun` 本身继续指向 Vercel，不要动。除健康检查外，服务只接受 `api.a2a.fun` 这个主机名，用 Render 自带的地址访问会得到 421，这是预期的。
7. 手动触发部署，等 `/readyz` 变为正常。

## 四、发布后检查

官网显示的连接地址来自 `vercel.json` 里构建命令的 `A2A_PUBLIC_MCP_URL`（现为 `https://api.a2a.fun/mcp`）。地址是占位内容、本机地址，或者某个客户端没有官方接入文档时，构建会失败。更换服务地址后，先通过下面的检查，再改这个值。

| 检查 | 应看到 |
|---|---|
| `curl -i https://api.a2a.fun/healthz` 和 `/readyz` | 200 |
| `curl https://api.a2a.fun/.well-known/oauth-authorization-server` | 所有地址都以 `https://api.a2a.fun` 开头 |
| `curl -i -X POST https://api.a2a.fun/mcp` | 401，带 `WWW-Authenticate` |
| 启动日志 `service.started` | `dev_login` 为 `false` |
| 真人登录、创建组织、连接一个智能体、查找一次、断开 | 每步正常，断开后立即失效 |
| 导出一次并下载 | 下载成功；在同一页面再按一次“下载”会被拒绝 |
| 直接打开 R2 对象地址 | 被拒绝 |

**核对 `TRUST_PROXY_HOPS`。** 它决定按哪个地址限流，填错会让限流失效，或让所有人共用一个额度。必须在真实环境里测：

```bash
bash scripts/check-limits.sh
```

它用同一个连接发 140 次请求，每次伪造一个不同的来源地址，再换新的连接访问几次。

- 应出现约 20 次 `429`，说明按真实地址限流，伪造的地址没有被采信。
- 一次 `429` 都没有：数值偏大（伪造的地址被采信），或偏小（按代理的地址计数，请求分散在几台代理上）。改用大量并发请求再测，每次伪造的地址都不同：仍然没有 `429` 是偏大，出现 `429` 是偏小。
- 出现 `429` 后，立刻用另一条网络（例如手机流量）访问 `https://api.a2a.fun/oauth/jwks`，应是 `200`。如果也是 `429`，说明所有人被算成同一个地址，数值偏小。

2026-12-25 在 Render 实测：填 `1` 偏小，900 次伪造地址各不相同的请求里有 313 次 `429`，即大家共用几台代理的额度。填 `3` 偏大，同样 900 次全是 `200`，而 400 次使用同一个伪造地址时恰好放行 120 次，即伪造的地址被采信。所以用 `2`。

两项都满足才算正确。每次更换代理或 CDN 后重测。

## 五、日常发布

### 9.16 一次同意，小事在对话里说“好”就行

迁移 `060_chat_rules`：连接表（`connections`）加一列 `chat_rules_at`，可以为空；加一张表 `chat_decisions`，记下哪些决定是智能体按本人在对话里的同意办的。不改动已有内容。

迁移 `061_documents`：加两张表，`asset_texts`（整张表和长文现在的样子）和 `asset_text_changes`（每次改动：谁、什么时候、几处、哪几行）。每一行有自己的编号，改动和退回都按编号认行；定时清理多一步，改动满 90 天以后忘掉其中的文字。不改动已有内容。还有留下的表或长文时不能退回，会直接报错。

日常工具的列表短了：`get_capability`、`check_workflow` 和 `record_checkpoint` 不再列出，智能体用到时通过 `find_tools` 找到，用法不变。`KEEP_DOCUMENTS` 打开时多列一个 `keep_document`。

- 以前分三次同意（留下普通方法；答复问题和退回提案；同事之间的请求），现在只同意一次，四样一起：加上事实、价格、规定，以及两条矛盾时选哪一条。关闭也是一起关闭。
- 以前同意过的不会自动变多。当时的页面写明价格和公司规定仍要在网页上确认，所以这一列留空，等本人重新同意。“我的连接”会写明以前同意了哪几样。
- 连接新的智能体时，授权页上有一个已经勾好的选项，写明包括什么、不包括什么。去掉勾就什么都不记。没有选组织时不显示，也不记录。同一个智能体重新连接时会重新问，以这次为准。
- 开启和关闭都记在组织的操作记录里（`connection.chat_on`、`connection.chat_off`）。
- 同意以后，这些事在对话里看过新旧内容、说“好”就办好：留下或更新自己负责的价格和规定，替换自己的方法，采用同事的更正，在两条矛盾的规定里选一条，用回以前的一版，改正“以前的工作要不要回头看”。没有同意的，照旧给网址。
- 所有这些合在一起，每人每天最多 10 次，超过以后改在网页上确认。版本页的历史写明是在对话里同意的。
- 用回以前的一版以后，只有中间被告知要用新版的人、或者读过新版的人会听到一次“以前那一版又有效了”。
- 同意过的人用 A2A Companion 时也一样：本人看过的才算数，计入每天 10 次，也留下记录。没有同意的，照旧。
- 更新时还开着的对话：客户端如果留着上一版的完整工具列表，又严格核对回答，同事请本人决定一件事时，`send_reply` 的回答可能显示为格式错误，其实已经照办。新开一个对话就好。短列表和 A2A Companion 不会遇到。

更新以后，用 `psql "$MIGRATE_DATABASE_URL"` 执行下面两段。第一段只列出，不改动：更新以前定好从某天起生效（`starts`）、后来又换了内容或日子（`newer`），但到那天仍会生效的版本（`plan`）。更新以后再改的会自动取消原来那一版，以前改的不会。列出来的，请维护人核对后用 `suspend_version` 停用 `plan` 那一版，还没有人用过它，所以没有人会被告知。没有列出任何一行就不用做什么：

```sql
-- plans put off before the upgrade that would still start
BEGIN;
ALTER TABLE asset_versions NO FORCE ROW LEVEL SECURITY;
SELECT p.org_id, p.asset_id||'@'||p.revision AS plan, p.payload->>'valid_from' AS starts, p.asset_id||'@'||max(n.revision) AS newer FROM asset_versions p
  JOIN asset_versions n ON n.org_id=p.org_id AND n.asset_id=p.asset_id AND n.revision>p.revision AND n.status='verified'
WHERE p.kind='knowledge' AND p.status='verified' AND as_start(p.payload->>'valid_from')>now() GROUP BY p.org_id, p.asset_id, p.revision, p.payload ORDER BY 1, 2;
ROLLBACK;
```

第二段让后台把每个组织的矛盾各看一遍：其中一条早已换成和另一条一致的新版、旧版服务却还留着的矛盾，就此关闭，不再请人决定。`INSERT` 后面的数字是组织数，再执行一次是 0：

```sql
-- close contradictions that a later version settled before the upgrade
BEGIN;
ALTER TABLE orgs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox NO FORCE ROW LEVEL SECURITY;
INSERT INTO outbox(org_id, topic, event_key) SELECT id, 'impact.rebuild', 'contradictions:9.16' FROM orgs ON CONFLICT DO NOTHING;
ALTER TABLE outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE orgs FORCE ROW LEVEL SECURITY;
COMMIT;
```

回退到旧版：不用退结构，旧版不认识这一列和这张表，价格和规定照旧在网页上确认，已经办好的决定不变。还没有提交的预览，旧版会请本人在网页上确认。只有一种旧版办不对：内容用回过以前的一版，现在又要更新。所以旧版运行以后，用 `psql "$MIGRATE_DATABASE_URL"` 执行下面第一段，结束这种预览，重新准备就行。一起退回 `8d46f07` 时，还要执行 9.15 的那一段。表里有记录时，`down` 会拒绝执行，因为删掉以后就看不出哪些决定是在对话里同意的。回退期间本人在旧版页面上只看得到“留下方法”和“答复”两样；关闭过的，新版不知道另外两样（问同事、价格和规定）也该关闭。所以**再升级时，新版开始服务以前**，执行下面第二段。

```sql
-- end previews of an update to something that was taken back to an earlier version
BEGIN;
ALTER TABLE confirmations NO FORCE ROW LEVEL SECURITY;
UPDATE confirmations SET status='cancelled', consumed_at=now(), payload=NULL, preview=NULL WHERE status IN ('pending','confirmed') AND action='commit_share' AND (payload->'stops_base'->'of' IS NOT NULL OR payload->'content'->'stops_base'->'of' IS NOT NULL);
ALTER TABLE confirmations FORCE ROW LEVEL SECURITY;
COMMIT;
```

```sql
-- forget the agreement on rules and on asking colleagues where somebody switched off any part of it meanwhile
BEGIN;
ALTER TABLE connections NO FORCE ROW LEVEL SECURITY;
UPDATE connections SET chat_rules_at=NULL, chat_asks_at=NULL WHERE chat_rules_at IS NOT NULL AND (chat_yes_at IS NULL OR chat_steps_at IS NULL OR chat_asks_at IS NULL OR greatest(chat_yes_at, chat_steps_at, chat_asks_at)>chat_rules_at);
ALTER TABLE connections FORCE ROW LEVEL SECURITY;
COMMIT;
```

第二段 `UPDATE` 后面的数字是有几个连接，0 表示没有。这些连接的价格、规定和同事之间的请求回到网页上确认，本人可以重新同意。

### 9.15 方法因为有错被停用或替换以后，以前的工作逐条看

迁移 `059_past_work`：停用记录（`version_stops`）加一列（停用的人说以前的工作要不要回头看），重看记录（`use_rechecks`）加两列（回答的是哪一次停用、当时能用的是哪一版），问题编号改为可以为空。不改动已有内容。本机试过上一版服务在它上面运行。

- `my_affected_uses` 在每个停用的版本下面列出本人自己登记过的使用：任务名、时间、交付（只有登记时同意写明的才有）、本人看过没有。没有写明交付的只算数量（`not_located`）。每条有自己的 `check`，用 `record_follow_up` 逐条回答；同一版本有几条都没有看过、结论又一样时，可以用 `not_looked_at` 里的一个 `check` 一次回答。它和“问题已改正”是两件事，回答一件不算回答另一件。没有写明是哪一件的旧客户端会被拒绝并请它重新查看，什么都不记录。
- 停用或替换的人可以说明 `past_work`：`look_again` 或 `not_affected`。没有说时，内容有错和严重问题按 `look_again`，作者写了原因的撤回也是；其他原因没有人被请去逐条看。泄露和权利问题始终不多说。确认页会写出来，作者停用自己的方法没有确认页，回答里会写出来。
- 说错了可以改：对已经停用的版本再调用一次 `suspend_version`，写上正确的 `past_work`，维护人在确认页核对后生效；作者自己写、自己停用的，本人说了就算。停用的人、时间和类别不变，同时写了 `why` 就换成新的说明，原来说过什么留有记录。改成 `look_again` 后，相关的人各听到一次；再改一次，以前的回答不算数，要重新看。
- 只改了说法（`not_affected`）又换了一版，后来那一版因为有错被停用时，用过改说法以前那一版的人也会被请去看，因为内容是一样的。只在同一步替换时这样连起来，单独停用不算。
- 更新以前停用的版本，也按原因处理。
- “有什么等我处理”里，每人每个版本仍然只有一条，写明有几件做完的工作用过它，以及现在该用哪一版。只改了说法的，什么都不提。更新后，早上的定时查看不会因此多提。全部看过以后，这一条消失，打开组织时也不再提。还不能判断的放在 `waiting`；本人定的日子到了，或者后来有了能用的版本，每个版本提一次：定的日子和新版本分开算，提过其中一个不会漏掉另一个。
- 除了上面两种，还有两种情况会再提一次。一种是本人还没有回答，而代替它的那一版后来也因为有错被停用：听过“请用新的”的人要知道那个新的也不对，以及现在该用哪一版。另一种是本人拿新版比过，而那个新版后来自己也因为有错被停用，而且没有为同一份交付登记过使用它。本人用那个新版做过别的工作时，两种工作合在新版那一条里计数，不另外提。
- 同一件事只提一次：平时查方法时顺带说过的（写明名称、哪里不对、现在用什么、有几件做完的工作用过它），早上的定时查看不再提；反过来也一样。同一个回答里已经写在 `stopped` 或 `on_hold` 里的，顺带的提醒不再重复。
- 一次最多给 50 条，用 `next_cursor` 继续，`complete` 为真才算看完。只看最近 180 天（`window_days`）。没有登记过的使用不知道，不说成没有受影响。本人现在不能再看的版本，不列出，也不计数，回答里会说明。

回退到旧版：先选上一次成功的部署，不用退结构。旧版不列出这些使用，也看不到对停用的回答，回答还在。旧版运行以后，**马上**用 `psql "$MIGRATE_DATABASE_URL"` 执行下面整段。它结束旧版看不懂、还没有提交的预览：写明了 `past_work` 的停用和替换（旧版会说已经完成，但说明没有记下，之后会请同事去看本来不用看的工作），写明了旧版本哪里不对的更正和批准（旧版会批准新的，但旧的不会停用，写的原因也不会保留），以及 9.12 和 9.13 里的那些。整个 R5 一起退回 `8d46f07` 时，只执行这一段就够了，不用再执行那两节的第一段。被结束的预览要重新准备。`UPDATE` 后面的数字是结束了几份，0 表示没有：

```sql
-- end every preview that 8d46f07 cannot carry out as shown
BEGIN;
ALTER TABLE confirmations NO FORCE ROW LEVEL SECURITY;
UPDATE confirmations SET status='cancelled', consumed_at=now(), payload=NULL, preview=NULL WHERE status IN ('pending','confirmed') AND (
  action='suspend_version' AND payload->>'past_work' IS NOT NULL
  OR action='commit_share' AND (payload->'stops_base'->>'past_work' IS NOT NULL OR payload->'content'->'stops_base' IS NOT NULL OR payload->'answers' IS NOT NULL)
  OR action IN ('approve_version','set_default') AND preview::text LIKE '%旧版本哪里不对%'
  OR action IN ('ask_colleague','answer_request') OR action='send_reply' AND payload->>'to'='request' OR action='withdraw_question' AND payload->>'question_id' LIKE 'request\_%');
ALTER TABLE confirmations FORCE ROW LEVEL SECURITY;
COMMIT;
```

回退期间另外两件事照各节做：建议设 `ORG_LEARNING=off`（9.14）；再升级以后，执行 9.12 和 9.13 各自的第二段。旧版接受或批准同事的更正时，不会停用原来那一版，和以前一样；已经交上去的更正里写的原因，旧版接受时会清除，找不回来。所以回退期间先不要接受以前交上去的更正。再升级以后执行一次下面这段，方法相同。它只列出，不改动：回退期间由旧版批准、而写明不对的旧版本仍在使用的更正。列出来的，请维护人核对后用 `suspend_version` 停用 `old` 那一版，写上 `why`，用过它的同事才会听到。没有列出任何一行就不用做什么：

```sql
-- corrections approved meanwhile whose version before still goes on
BEGIN;
ALTER TABLE submissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE asset_versions NO FORCE ROW LEVEL SECURITY;
SELECT s.org_id, o.asset_id||'@'||o.revision AS old, n.asset_id||'@'||n.revision AS new, s.content->'stops_base'->>'why' AS why FROM submissions s
  JOIN asset_versions n ON n.org_id=s.org_id AND n.asset_id=s.asset_id AND n.revision=s.result_revision AND n.status='verified'
  JOIN asset_versions o ON o.org_id=n.org_id AND o.asset_id=n.asset_id AND o.revision=coalesce((s.content->'stops_base'->>'of')::int, s.base_revision) AND o.status='verified'
WHERE s.status='accepted' AND s.content->'stops_base' IS NOT NULL ORDER BY 1, 2;
ROLLBACK;
```

有人回答过，或者有人写过 `past_work` 以后，`059` 不能退回。

### 9.14 重看旧工作，只算看过的那一项

迁移 `058_exact_rechecks`：重看记录（`use_rechecks`）加四列（第几次关闭、同一次回答的编号、本人定的日子、当时有没有能用的改正版），都可以为空，不改动已有内容。本机试过上一版服务在它上面运行。

- `my_affected_uses` 给每项修订一个 `check`。`record_follow_up` 用 `checks` 写明本人看过哪几项，其余继续等着。修订有变化（包括改正版刚刚能用、又被停用，或者问题重新打开），或者已经另外回答过，就拒绝并请智能体重新查看，什么都不记录。
- 旧的工具列表里没有 `checks`。这时只有“和这次使用有关的修订一共只有过一项，还没有定下来”才照常记录（使用以前就关闭的问题不算），其余拒绝，带 `refresh`。智能体更新工具列表以后就能写明。
- “还不能判断”不再从清单里消失：问“有什么等我处理”时还在，和等别人的事放在同一组（`waiting`），写明是本人先放下的，定了日子的写出日子。使用超过 180 天、问题又重新打开，也还在，问题重新打开的会写明。早上的定时查看平时不提：本人说了哪一天再看，到那天提一次；改正版后来能用了，也提一次，两者互不代替。中间已经重新回答过的不再提。本人没有说，就不定日子。没有设定时查看的，到那天不会有人主动提。
- 同一份工作后来又有新的修订，还没有回答的，定时查看会再提一次。以前上一项提过以后，新的一项可能不再提。更新后第一次定时查看时，以前有过两项以上修订又没有看过的工作，可能会多提一次。180 天以前说过“还不能判断”的，会重新出现在清单里，之后又有新修订的也会提一次。
- 上一版一次记到几项修订上的说明，原文保留，标明“可能只说了其中一项”（`scope_unsure`），不会重新打开。

回退到旧版：先选上一次成功的部署，不用退结构。旧版会把“还不能判断”当作已经回答，也会把一次回答记到所有没看过的修订上。所以回退期间建议设 `ORG_LEARNING=off`，或尽快回到新版：旧版写下的记录会被标明，本人定的日子还在。有人用新版回答过以后，`058` 不能退回。

### 9.13 请一位同事决定一件事

比 9.12 多一个迁移 `057_requests`：两张新表（`requests`、`request_events`），组织表加一列（默认关闭），连接表加一列，不改动已有内容。

- 更新以后没有任何变化，直到组织的所有者在 `/connections` 按“允许成员请同事决定”。关着的时候，智能体只写好文字，由本人自己转发，服务不保存也不发送。
- 以前同意过“答复问题、退回提案时在对话里说好就行”的人，答复同事的请求仍然要在网页上按一次，直到他另外同意（`/connections` 里“请同事决定，答复同事请你决定的事”）。
- 关闭以后不能再发新的。已经发出的，对方仍然可以答复，本人仍然可以撤回。`ORG_LEARNING=off` 时发送和答复都停止，查看和撤回照常。
- 文字只有发出的人和收到的人能看到。所有者看不到，导出里也没有；数据库的备份里有，和提问一样。

回退到旧版：选上一次成功的部署，不用退结构。旧版不认识这两张表：收到的请求在回退期间谁也看不到，换回新版以后还在。旧版运行以后，**马上**用 `psql "$MIGRATE_DATABASE_URL"` 执行下面整段，结束还没有按下的预览：

```sql
-- end previews of requests to one colleague
BEGIN;
ALTER TABLE confirmations NO FORCE ROW LEVEL SECURITY;
UPDATE confirmations SET status='cancelled', consumed_at=now(), payload=NULL, preview=NULL WHERE status IN ('pending','confirmed') AND (action IN ('ask_colleague','answer_request') OR action='send_reply' AND payload->>'to'='request' OR action='withdraw_question' AND payload->>'question_id' LIKE 'request\_%');
ALTER TABLE confirmations FORCE ROW LEVEL SECURITY;
COMMIT;
```

旧版里有人退出组织时，他发出的请求不会清除（回来以后也看不到，但文字还在库里）。所以换回新版以后执行一次：

```sql
-- erase what somebody asked who has left meanwhile
BEGIN;
ALTER TABLE requests NO FORCE ROW LEVEL SECURITY; ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;
UPDATE requests r SET status='withdrawn', text=NULL, answer=NULL, other_id=NULL, task_kind=NULL, version=version+1 WHERE status<>'withdrawn' AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=r.org_id AND m.user_id=r.asker_id AND m.status='active' AND m.joined_at=r.asker_since);
ALTER TABLE requests FORCE ROW LEVEL SECURITY; ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
COMMIT;
```

有人发过请求以后，`057` 会拒绝连结构一起退，因为那会丢掉别人答应过的话。

### 9.12 问题的语言，一次确认就生效并答复

比 9.11 多一个迁移 `056_question_answers`：问题表加三列（语言、市场、提问人看到哪里），问题记录加两列（“只决定这一件事”、“答复的文字抄自那个版本”），不改动已有内容。本机试过旧版服务（`ed01bf4`）在它上面运行，新版写下的问题和答复都能打开。

- 已有的问题一律记为“提问人看过”，所以更新当天没有人会收到一批旧答复的提醒。
- “只决定这一件事”的答复，在旧版里显示为“目前还没有现成的方法”，下面有决定的原文。旧版不会说明它只适用于这件事。
- 一次确认就答复的问题，记录里存有一份规定的原文，给提问人看。新版里，维护人和所有者能看那个版本时才看得到这份原文。旧版没有这个限制：许可撤销以后，他们在问题记录里仍会看到，再升级就恢复限制。

回退到旧版：先选上一次成功的部署，不用退结构。旧版运行以后，**马上**用 `psql "$MIGRATE_DATABASE_URL"` 执行下面整段。它结束还没有提交、又带着“同时答复一个问题”的预览。旧版看不懂这一部分：同事撤回问题以后，原话还会留在维护人的预览里，最多 24 小时；维护人确认这样的预览，规定会生效，问题却没有答复。被结束的预览要重新准备。`UPDATE` 后面的数字是结束了几份，0 表示没有：

```sql
-- end previews that answer a question
BEGIN;
ALTER TABLE confirmations NO FORCE ROW LEVEL SECURITY;
UPDATE confirmations SET status='cancelled', consumed_at=now(), payload=NULL, preview=NULL WHERE action='commit_share' AND status IN ('pending','confirmed') AND payload->'answers' IS NOT NULL;
ALTER TABLE confirmations FORCE ROW LEVEL SECURITY;
COMMIT;
```

旧版也不认识语言和市场这两列：回退期间撤回的问题，文字照常清除，这两个代码会留下。再升级以后执行一次，方法相同：

```sql
-- clear what a withdrawn question was about
BEGIN;
ALTER TABLE questions NO FORCE ROW LEVEL SECURITY;
UPDATE questions SET language=NULL, market=NULL WHERE status='withdrawn' AND (language IS NOT NULL OR market IS NOT NULL);
ALTER TABLE questions FORCE ROW LEVEL SECURITY;
COMMIT;
```

要连结构一起退时，先确认没有“只决定这一件事”的答复。有的话迁移会拒绝并说明，因为退掉那一列以后，就再也分不清它和“还没有方法”。

### 9.11 负责人自己确认就生效

比 9.10 多一个迁移 `055_own_confirmed`：给版本和提案各加一列，不改动已有内容。旧版服务可以在它上面运行。

1. 合并，再照“每次发布都要做的”备份并运行 `operator.sh upgrade`。从 `053_admitted_database` 更新时应看到两行：`054_version_stops` 和 `055_own_confirmed`，结尾的 ✓ 写着更新到后一个。
2. 在 Render 手动部署，再看 `/readyz`。没有新变量。
3. 请大家新开对话，智能体才会看到新的说明。

- 所有者关掉“先用起来”的组织，这一项也不生效，照旧先批准。
- 回退：选上一次成功的部署即可，不用退结构。旧版不认识“负责人确认”，会把这些内容显示成新方法；两位同事都反馈其中一条有效时，第二次反馈会报错，内容和别的操作不受影响。

### 9.10 说错了，一次改好

比 9.9 多一个迁移 `054_version_stops`：新增一张表，记下哪个版本因为什么停用，不改动已有内容。旧版服务可以在它上面运行。

1. 合并，再照“每次发布都要做的”备份并运行 `operator.sh upgrade`。应看到一行 `054_version_stops`，结尾的 ✓ 写着更新到它。
2. 在 Render 手动部署，再看 `/readyz`。没有新变量。
3. 请大家新开对话，智能体才会看到新的说明。

- 以前停用的版本没有补记原因，查找时不会提到它们。
- 回退：选上一次成功的部署即可，不用退结构。

### 9.9 答复丢了，决定也不会丢

比 `b4c6fa3` 没有新的迁移，也没有新的变量。合并后只要在 Render 手动部署，再看 `/readyz`。

- 服务不知道一次答复有没有人看到：客户端可能中途退出，下一次也可能换了智能体。所以要由本人决定、还没有决定的事，三天后定时查看会再说一次，之后每七天一次，办完为止。只有这一类会重复，也不需要任何人点“已读”。
- 上一次答复丢了，十分钟内同一个智能体仍能取回，即使下一次查看已经有新的事。
- 回退：选上一次成功的部署即可，不用退结构。两个版本可以轮流在同一个数据库上运行，在本机试过。

### 9.8 待办不遗漏、用自己的叫法找到方法

比 `0e0ab0d` 没有新的迁移，也没有新的变量。合并后只要在 Render 手动部署，再看 `/readyz`。

- 定时查看每次只把真正列出来的记为“说过”，其余下次继续；同事补充了内容，或事情变成由本人决定，会再说一次。记录还在 `052` 的 `reminders` 表里，格式多了版本。
- 回退：选上一次成功的部署即可，不用退结构。旧版不认识新的格式，回退后第一次定时查看会把还在等的事再说一遍，之后照旧。手动问“有什么等我处理”一直是完整的，不受影响。
- 只想停下定时查看：各人删掉自己智能体里的那个定时任务；不再向新的人提议，用 `SCHEDULES_OFF_FOR`。

### 9.7 这一版：恢复出来的库要先核对

比 `37ae06d` 多一个迁移 `053_admitted_database`。它只加一张表，记下哪个数据库可以使用。旧版服务可以在它上面运行。

1. 合并，再备份并运行 `operator.sh upgrade`。这时线上的服务要开着：命令看到有服务正在用这个库，才会自动把它记为“可以使用”。应看到一行 `053_admitted_database` 和结尾的 ✓。
2. 出现“注意：这个数据库还没有启用”时，先运行 `bash scripts/operator.sh admit`，再部署。
3. 在 Render 手动部署，再看 `/readyz`。

从这一版起，服务启动前会核对数据库的名字和编号。恢复或复制出来的库对不上，服务就不启动，日志写着 `has not been cleared for use`；Render 会让旧的部署继续运行。换数据库的名字、换主机名或升级 PostgreSQL 的大版本以后，也会对不上，做法见第六节。

### 9.6 上一版

比 `86dcb2f` 只多一个迁移 `052_reminders`：新增一张小表，记住“定时查看说过什么、提议过没有”，不改动已有内容。旧版服务可以在它上面运行。

1. 合并，再照“每次发布都要做的”备份并运行 `operator.sh upgrade`。应看到一行 `052_reminders`，结尾的 ✓ 写着从 `051_replies_in_chat` 更新到它。
2. 在 Render 手动部署，再看 `/readyz`。没有必须填的新变量。

### 9.5 这一版

比 `655e004` 只多一个迁移 `051_replies_in_chat`：给三张表各加一列，不改动已有内容。旧版服务可以在它上面运行。

1. 合并，再照“每次发布都要做的”备份并运行 `operator.sh upgrade`。应看到一行 `051_replies_in_chat`，结尾的 ✓ 写着从 `050_first_use` 更新到它。
2. 在 Render 手动部署，再看 `/readyz`。不用新的变量。
3. 请大家新开对话。在对话里答复同事，要本人先在网页上同意一次。

### 9.4 上一版：留下就能用

比 `2c86a2d` 只多一个迁移 `050_first_use`：给几张表各加几列，并更换几个函数，不改动已有内容。

1. 合并，再照“每次发布都要做的”备份并运行 `operator.sh upgrade`。应看到一行 `050_first_use`，结尾的 ✓ 写着从 `049_platform_feedback` 更新到它。
2. 在 Render 手动部署，再看 `/readyz`。不用新的变量。
3. 部署以后，所有组织的普通方法都是“留下就能用”。以前已经提交、还在等的内容不会自动生效，仍要处理。所有者可以在“我的连接”改回“先批准、后使用”。
4. 请大家新开对话，理由见下面“打开着的对话要重新开始”。

### 9.3 那一版

比 `319c800` 只多一个迁移 `049_platform_feedback`，它只增加表、一个不能登录的角色 `a2a_desk` 和 `orgs` 的一列，不改动已有内容。旧版服务可以在它上面运行，在本机试过。下面第 2 步以后都**没有在真实的 Render 上试过**。

1. 合并之前，核对三样：
   - Render 的 Environment 里，`ORG_LEARNING` 和 `render.yaml` 一致。
   - Render 的 Blueprint，Auto Sync 是 **No**。原因见下面“Blueprint 的自动同步”。
   - 隐私政策（`site/privacy/index.html`，中文和英文各一处）写的日期，是网站对外的那一天。不是的话，先改好再合并。
2. 合并，再照“每次发布都要做的”备份并运行 `operator.sh upgrade`。应看到一行 `049_platform_feedback`，结尾的 ✓ 写着从 `048_waiting_bytes` 更新到它。
3. 在 Render 的 Environment 里加上 `PLATFORM_FEEDBACK=on` 和 `TEAM_EMAILS`，选 **Save only**。填哪个邮箱见第一节。在 Render 里填的值不加引号，只有 `render.yaml` 里要加。
4. 先让网站对外：打开 `https://a2a.fun/privacy/`，日期还是旧的，就在 Vercel 的 Deployments 里打开这次提交的部署，选 Promote。隐私政策写明了怎样保存反馈，所以开关是 `on` 的服务发布之前，网站必须已经是新的。再发布服务：在 Render 手动触发部署。`/readyz` 正常以后，像每次发布一样运行一次 `bash scripts/operator.sh status`，见第八节。
5. 做一次 `operator.sh rehearse-restore`，见第六节。
6. 用团队的账号打开 `/do`，在“设置和记录”里点“给 A2A.FUN 团队的反馈”。页面应是空的，打开“关于这一页”，里面写着正在运行的提交编号和“反馈功能开着”。还是“关着”，就是名称或值写错了，服务不会报错。再换一个账号，确认没有这条链接。
7. 要手机响，先设好 `ALERT_WEBHOOK_URL`，见第九节。没有它，**什么都不会响**，只能自己每周看 `/do`。
8. 以后要关掉它，把 Render 和 `render.yaml` 两处的 `PLATFORM_FEEDBACK` 都改成 `off` 并重新部署。只改一处，下一次同步会改回去。
9. 在智能体里**新开一个对话**，旧的对话还不认识这项功能。在自己的组织里寄两份虚构的反馈，一份是安全问题。手机应收到 `report.private`。两份都在团队的页面上用“这次不改”答复。不要为试用按“开始处理”：它会用掉这周三个任务里的一个，编号不会还回来，撤回以后还会要你停下一项并不存在的工作。
10. 趁这两份还有文字，再做一次 `rehearse-restore`，然后由本人在 `/do/platform` 撤回。
11. 最后在 `SECURITY.md` 里写上这条新的途径，不要提前写。

### 9.2.3 那一版

从 `035` 更新到 9.2.3 按这个顺序，每一步成功了才做下一步：

1. **先加两个变量。** 在 Render 的 Environment 里加上 `TOOL_LIST=short` 和 `ORG_LEARNING=off`，见第一节，保存时选 **Save only**。同时看一眼 `TRUST_PROXY_HOPS` 是否已经是 `2`，这一版起它也必须填写。没有它们，新版服务不启动，旧的部署继续运行。
2. **合并到默认分支之前，先关掉两处自动更新，再合并。** 合并必须在更新数据库之前：第 3 步的命令从默认分支取代码。
   - Render：把 Blueprint 的 Auto Sync 改成 **No**，见下面“Blueprint 的自动同步”。
   - Vercel：合并可能自动发布新网站，那时新版服务还没有运行，网页上的命令和说明就对不上。在这个项目的 Settings > Environments > Production > Branch Tracking 里关闭 “Auto-assign Custom Production Domains”（那里现在怎样设置，由运营者核对）。关闭以后，合并仍会构建网站，但先不对外。
3. **更新数据库。** 从线上的 `035` 升级时，新的迁移共 12 个：`036` 和 `038` 到 `048`（没有 `037`）。`036_rubrics`（检查所用的标准必须合格）、`038_write_stop`（停止写入的开关）、`039_upkeep`（清理过期记录）、`040_backup_read`（不解除隔离的备份）、`041_reading_speed`（读取更快）、`042_attention`（一天只提醒一次）、`043_general_standard`（通用检查标准）、`044_questions`（成员留下的问题）、`045_closings`（历次处理结论和复查）、`046_ways`（可能重复的登记和智能体编号）、`047_kept_promises`（邀请和操作记录按期删除、注销期满提醒）、`048_waiting_bytes`（等待确认的内容也计入存储量）。它们不改动已接受的内容。`047` 有一处会清除文字，不能恢复：已经离开的人留下的、还没有接受的提案会撤回。旧版服务可以在新结构上运行，所以中间不用停机。有两件事先告诉大家：**更新的那一刻，个别请求可能报错（500）**，再试一次就好，原因见下面“每次发布都要做的”第 3 步；**从更新数据库到新版服务运行起来，请所有者不要移除成员，也请成员先不要退出**，原因见第七节。线上现在是哪个编号，更新时屏幕会显示，以它为准。怎样看出真的更新了，见下面“每次发布都要做的”第 3 步。更新之前先记下恢复点，见“更新之前的备份”。
4. **发布新版服务之前，运行 `bash scripts/operator.sh reviews`，把列出的内容告诉对应组织的所有者。** 它只读。`036` 之后，只靠不合格标准通过的批准不再推荐，直到重新检查，原因见下面“独立评审所用的判断标准必须合格”一条。没有列出任何内容，就直接做下一步。
5. **然后同一时间发布服务和网站。** 服务在 Render 手动触发部署；`/readyz` 正常以后，马上在 Vercel 的 Deployments 里打开这次提交的部署，选 Promote，网站就对外了。服务自己也要读 `site/agents.json`，和网站用的是同一份；镜像里已经包含，不是用镜像运行时要一起带上，缺了服务就不启动。网站上的隐私说明写了成员留下的问题怎样保存，所以打开 `ORG_LEARNING` 之前，网站必须已经是新的。
6. **请大家新开对话。** 见下面“打开着的对话要重新开始”。
7. **做第四节的检查，确认没有问题，再由运营者决定何时把 `ORG_LEARNING` 改成 `on`。** 后来决定打开，所以 `render.yaml` 里现在是 `"on"`。每次合并改动 `render.yaml` 的版本之前，先在 Render 核对两样：Environment 里的 `ORG_LEARNING` 和文件里的一致；Auto Sync 是 **No**，不然合并就会套用整个文件，见下面“Blueprint 的自动同步”。

出了问题，先把 `ORG_LEARNING` 改回 `off`，两处都改，见第一节；不要退结构，见第七节。

### 每次发布都要做的

1. `make test` 和 `make acceptance` 通过。
2. 先备份：记下恢复点，能用电脑时再做一份自己的，见下面“更新之前的备份”。
3. 如有新迁移，先更新数据库结构。**要发布的版本须先合并到默认分支 `main`**，命令从那里取代码。在 Google Cloud Shell 里整段粘贴：

   ```bash
   cd ~/a2a 2>/dev/null || { git clone https://github.com/oviswang/a2a.git ~/a2a && cd ~/a2a; }
   git pull --ff-only && bash scripts/operator.sh upgrade
   ```

   屏幕会显示三个编号：这份代码的最后一项迁移、GitHub 上 `main` 的最后一项迁移、数据库现在的编号。**真的更新了，会看到两样**：
   - 一列刚加上的编号，每行一个。从 `049` 更新到本版本只有 `050_first_use` 一行；从 `035` 更新是 14 行，`036_rubrics`，然后 `038` 到 `050`；
   - 结尾有一行以 ✓ 开头，写着从哪个编号更新到哪个编号，后一个是要发布的版本的最大编号，本版本是 `050_first_use`。

   写着“这次没有要更新的”，说明以前已经更新过。结尾是 ✗ 就是没有成功，照那一行说的做。只有写着“数据库结构没有更新完”时，才是等几分钟再运行。写着“什么都没有更新”时，等待没有用：没有读到数据库，要核对 IP 和连接串；数据库是空的，多半是粘贴了另一个库的连接串；这份代码比 `main` 旧，要先取得新的代码；已经执行过的迁移和代码里的不一样，要找帮你部署的人。查不到 `main`、又没有要更新的，它不下结论。想再核对一次，重新运行同一条命令，不会有坏处。`046` 之前的 `operator.sh` 没有这项核对：合并之前运行，它显示 `nothing to do`，最后也有一个 ✓，其实什么都没有更新。所以先合并，并且一定要看到编号。

   更新时还可能遇到这几件事：

   - **个别请求报错（500）。** `046` 给 `connections` 表加一列，正在运行的服务在那约 0.1 秒里可能取不到登录信息，数据库日志写着 `return type mismatch in function declared to return connections`。本机故意反复更新、30 个客户端同时请求，约 2,350 次里有 55 次。再试就好，没有人因此退出登录。所以挑人少的时候更新。
   - **数据库一直不回答。** 30 秒后会写明 `The database did not answer within 30 seconds`，什么都没有更新。先核对有没有加入这台电脑的 IP。
   - **从还没有合并的分支更新过。** 合并以后，先在 `~/a2a` 里运行 `git checkout main`，再运行上面那段命令；不然 `git pull` 会失败。

   也可以用主人的连接串运行 `migrate.ts up`。服务的登录名和连接串不变，不要重新运行 `operator.sh db`，它会换掉服务的密码。旧版服务会继续在新结构上运行，所以迁移要兼容上一版。
4. 手动触发部署，同时让网站对外（上面第 5 步），再做第四节的检查，并请大家新开对话。
5. 把这个版本告诉客户端的回答格式存下来，下一次发布时用来核对：`node scripts/answer-descriptions.ts > tests/releases/<提交编号>.json`。放进去以后，`tests/integration/open-conversation.test.ts` 会自动核对它。

### 更新之前的备份

- **恢复点（首选，手机就能看）。** Render 的付费数据库一直在自动备份，可以恢复到过去的某个时间：Hobby 工作区 3 天，Pro 或更高 7 天，免费的数据库没有。打开数据库的 **Recovery** 页，确认有 Point-in-Time Recovery，记下更新前的时间。不能恢复到最近 10 分钟以内，所以记下以后等 10 分钟再更新。恢复会新建一个数据库，原来的不动。
- **自己的备份文件（要用电脑）。** 在合并后的代码目录运行 `node scripts/backup.ts dump`，见第六节。需要 PostgreSQL 16 或更新的 `pg_dump`。结构还没有到 `040` 时它会短暂改动一项隔离设置，见第六节。手机上没有现成的命令：`rehearse-restore` 要结构到了 `040` 才能用，所以在更新之后做。
- **不要依赖 Render 的 Create export，也不要直接用 `pg_dump`。** 所有组织的表对主人也按行隔离。本机用主人的登录名直接运行 `pg_dump`，会因为这条规则而失败。Render 用什么登录名做导出，它的文档没有写，这里没有试过。

### Blueprint 的自动同步

Render 的文档写明（2026-12-26 查阅，[Blueprints](https://render.com/docs/infrastructure-as-code)、[文件格式](https://render.com/docs/blueprint-spec)）：用 `render.yaml` 创建的 Blueprint 默认打开 Auto Sync，每次推送到所连的分支、并且改动了 `render.yaml`，Render 就自动套用这个文件，并部署受影响的服务。没有在真实账号上试过。合并可能带来的事：

- **服务自己开始部署。** 服务的自动部署已在 `render.yaml` 里关闭（`autoDeployTrigger: "off"`），但同步是另一条路，文档没有说它会不会因此停住，所以当作会。数据库还没有更新时，新版服务会拒绝启动，旧的部署继续运行。
- **网页上改过、和文件不一样的设置被改回去。** 例如临时加入的 IP 会被清掉，`ORG_LEARNING` 变回文件里的 `on`，在网页上停用过也会重新打开，硬盘大小和文件对不上。**服务的规格也会改回文件里的 `0.5c-512mb`**：在网页上升级过服务，就把 `render.yaml` 里的 `plan` 改成同样的，再同步。`sync: false` 的密钥不会动，文件里没有写的变量会保留，数据库的规格也会，因为文件里没有写它。

在哪里看、怎样关：Render > **Blueprints** > 这个 Blueprint > **Settings** > **Auto Sync**，改成 **No**。以后要套用文件时，在 Blueprint 的页面点 **Manual sync**，它同样会改回上面那些设置。`render.yaml` 里没有能关掉它的写法，只能在这个页面上关；用命令行创建 Blueprint 时另有选项 `--auto-sync`。服务不是由 Blueprint 创建的，就没有这一项。

### 打开着的对话要重新开始

客户端在对话开始时取得工具列表，之后不会再取。`9719cac` 及更早的版本在列表里写死了回答的格式，连显示给人看的文字也在内。换成新版以后，严格核对格式的客户端会拒绝一部分回答，显示类似：

> Structured content does not match the tool's output schema

- **事情多半已经做了**，只是回答没有显示出来。不要马上重做，先新开对话看一眼。接受邀请是例外：现在要先在网页上确认，而网址没有显示出来，所以还没有加入，在新对话里再说一次就好。
- **怎么办**：新开一个对话。还是一样，就让客户端重新连接 A2A.FUN。原来的登录仍然有效。
- 主要会遇到的是：查看能力的方法（`get_capability`）、查看自己的贡献（`get_my_contributions`）、接受邀请（`accept_invite`）、完成一次检查（`record_review`），以及内容里有新状态的 `commit_share`、`get_submission`、`list_submissions`、`list_due_reviews`、`get_delivery`。很少用到的 `discover_candidates` 和 `record_adaptation_decision` 也可能遇到。完整的清单在 `tests/integration/open-conversation.test.ts`。查找、阅读和登记采用不受影响。
- 服务改不了这件事：它不知道一个对话手里是哪一份列表，而旧格式只容得下旧的文字，照着填就要写不真实的内容。
- 试过：官方协议库的客户端会拒绝；一个 Claude Code 版本在 `get_capability` 上没有拒绝。其他客户端没有试过。

这一版起，格式只固定类型、编号和状态，显示给人看的文字和可以不填的字段不再固定，短列表和 A2A Companion 根本不带格式。所以以后只改文字不会再这样；增加新的状态仍然可能，`tests/integration/open-conversation.test.ts` 会列出是哪些。

### 这一版带来的变化

从 022 升级到 048 不改动任何已接受的内容和许可，旧资料照常可读可用，只有下面几点不同。请先告诉各组织的所有者：

- 资源登记的授权依据如果是本组织一份已撤销或已过期的许可，运行迁移后，这项资源和依赖它的内容会立即停用。
- 一个版本有更新的已批准版本，而新版后来被停用时，旧版不再自动推荐，除非维护人推荐的就是旧版，或者重新确认了旧版。
- 资源以及需要它的内容，只能用于资源登记的允许用途和它的授权依据都允许的用途。以前只看内容本身的许可。
- 开始日期还没到的规则（知识），以及需要它的内容，到那一天才能使用。以前批准后就能用。
- 没有通过独立复验、或有未关闭严重问题的单份资料，不能再登记采用，正在使用的任务会收到停用提示。
- 还在等待审核的提案，如果缺少新要求的内容（例如“决定”的理由和依据、失败记录的重现引用），不能直接接受，要退回补齐后重新提交。
- 批准和更改推荐的要求更严：必过用例要两位评审人，已知的失败样本要重新测过。已经批准的不受影响，除非之后又关联了严重反例。
- 独立评审所用的判断标准必须合格：是本组织批准过的判断标准，没有停用、没有被否决，它的许可仍允许阅读和内部复核，它依赖的资料也没有停用，适用范围覆盖被评审的内容。只靠不合格标准通过的旧批准不再推荐，直到用合格的标准重新评审；需要它的内容和能力也一起停下；原来的评审和审计记录都保留。更新数据库结构后、部署新版之前，运行 `bash scripts/operator.sh reviews` 查看有哪些（`needs` 表示只因它需要的那一项而停下），维护人用 `list_due_reviews` 看到同样的内容。标准只是有了新版本、到期，或它自己要重新评审时，不会停止推荐，只提示维护人。
- 必过用例要两位评审人在同一个样本上分别实际运行并通过。原来的评审失效后，这类内容也要重新有两位才恢复推荐。
- 升级前登记的评测计划照常使用，重新提交同一份计划仍会得到原来那份；计划写明的判断标准如果后来被停用或收回，适配结论会要求重新评测。新登记的计划，`hard_gate_refs` 必须是合格的判断标准的固定版本。
- 还没有提交自己意见的评审人，看不到作者、交付形式和他人意见，也不会被告知是否已有他人评审过；导出里会写明“等你先独立评审”。
- 智能体在工作时自动查找组织的方法，现在要两边都同意：本人对这个客户端同意过，并且组织开着 `auto_suggest`。已有的连接一律是关闭，所以以前开过这个开关的组织，自动查找会先停下，直到每个人在 `/connections` 页面开启，或重新授权时勾选。本人开口查找不受影响。
- 已经离开组织的人，留下的还没有接受的提案会撤回，文字清除。以后有人退出或被移除时自动这样做，确认之前会说明。
- 注销组织时，不再能选择“备份与内容一起删除”，因为每份备份都包含所有组织。备份最多保留 30 天。保留期满后，成员不能再查看内容，由你运行 `delete-org` 删除，见第八节。
- 更换维护人要先确认，原来的维护人会收到提醒。
- 谁读过、用过哪个版本的记录，满 365 天删除。谁批准或停用了哪个版本、为什么停用会一直保留。邀请在到期 30 天后删除。
- 登记采用（`report_use`）也按这两个条件：没有同意时，智能体要先问本人，再用 `explicit:true` 登记。已经打开的旧对话和旧版 A2A Companion 不知道这一点，会收到说明原因的拒绝；请更新 A2A Companion。
- 每次同意和关闭自动查找都会留下记录（`lookup_agreements`，只追加）。邀请会显示邀请人的登录邮箱；之前发出的邀请没有这一项。
- 已有组织的 `auto_suggest` 保持原值。之后新建的组织默认开启，创建前的预览会写明，所有者随时可以在 `/connections` 页面或用 `set_org_controls` 关闭。没有 A2A Companion 的所有者也能在这个页面开启和关闭。
- 授权页面多了两种选择：接受发给本人的邀请并直接用这个组织，或创建新组织。以前要先选“暂时不使用组织”、在对话里接受邀请、再授权一次。已有的连接不变。
- 邀请成员、把成员设为维护人、处理提案、检查和批准，现在由本人在 `/do` 网页上完成，用平常的登录，手机上也可以，不需要 A2A Companion。智能体遇到这些操作时，会收到对应网页的地址。所有者在对话里说好的事（邀请、调整权限、移除、换维护人、导出、注销），智能体可以先填好，由所有者在网页上按一次。已有的连接不用重新授权，用 A2A Companion 的做法也照旧。邀请仍然不会自动发送：确认后得到一段文字，用邀请人所看网页的语言，另附英文（英文网页附中文），由邀请人自己发给对方。
- 移除成员、为没有维护人的内容选择由谁维护，以及本人退出组织，现在也有自己的网页（`/do/people`、`/do/leave`）。在对话里要求退出时，总是先在确认页核对，不再直接退出。
- 成员留下的问题和使用反馈也有自己的网页（`/do/question`、`/do/report`），列在 `/do` 上。维护人在手机上就能接手、追问、答复，成员能看答复、补充和撤回，回访人能登记后来怎样。`ORG_LEARNING=off` 时，这些网页还能看、撤回、清除和放回，不能领取、答复或补充。
- 导出、许可、谁能打开受限资料、推荐哪个版本，也有自己的网页（`/do/exports`、`/do/licenses`、`/do/access`、`/do/recommend`）。在网页上发起的导出不属于任何连接，断开连接不会让它停下；退出、不再是所有者和各个开关仍会。退回 `046` 之前的代码时，这样的导出会被拒绝，需要重新发起。
- 看过别人的意见以后再登记的检查，只作参考，不算独立检查。
- 共享之前的预览会写明：能查看这条内容的成员会看到是谁写的。这一点以前就是这样，只是没有说。检查的人交出自己的结论之后才看到。留下问题的人始终不显示。
- 服务的网页现在有 20 种语言，和网站一样。跟随浏览器的语言，也可以在页面上切换，选择记在 Cookie 里。网站上的链接带着语言（`/language/<语言>?next=`），引用的按钮名称取自服务自己的译文，所以先发布服务，再让网站对外；要撤下一种语言，两边都要重新发布。隐私政策、使用条款、A2A Companion 和运营命令仍只有中文和英文。18 种译文里，凡是需要本人作决定的网页，上面的文字由另一位没有先看原文的读者回译核对，改动后要重新核对，否则 `tests/unit/texts.test.ts` 不通过；拒绝的理由没有这样核对。翻译和回译都由 AI 模型完成，都还没有母语者读过。网站上不带语言的 `/join` 和首页一样跟随浏览器的语言，中文页面的链接写明 `?lang=zh-CN`。网页样式的地址带有内容的校验值，发布新版后不会用到旧样式；原来的地址 `/assets/trusted.css` 继续有效。
- 邀请的文字现在指向一个可以直接加入的网页（`/do/join`），网站上“收到邀请”的说明也按这个写。服务和网站要一起发布，否则按钮和说明对不上。
- 组织还没有为某类工作批准过判断标准时，可以先用通用检查标准 `a2a:general-review@1` 检查单份资料。它由 A2A.FUN 提供，不是组织自己的标准，检查过的版本会写明。检查人仍然不能是作者。组织批准过自己的标准后就不能再用它登记新的检查，已有的检查继续有效。退回 `043` 之前的代码时，只靠它通过的批准不再推荐，记录保留。
- 没有参与制作的维护人，可以在一个网页上登记检查并批准。两步仍分别记录。别人的检查如果提出了问题，只登记检查，不批准。
- `prepare_share` 不再要求一次给全所有字段：缺什么会一次说明。组织只有一份可用许可时会自动填上，并在确认页写明。只给出 `kind` 时，它直接回答这一类要填哪些字段和一个示例，不收也不存任何内容。
- 智能体自己发起的查找最多用 4 秒，排队的时间算在内。超过、排不上队或数据库不可用时，它收到 `lookup_not_answered`，直接继续工作，不再重试，也不打扰本人。本人要求的推荐仍按原来的时限；搜索最多运行 8 秒。
- 智能体自己发起的查找和登记只能带简短的类别或组织里已有的名称。描述、长名称会被拒绝，不写入记录。
- 没有找到内容的搜索不再写入审计记录。以前的记录不改动。
- `ORG_LEARNING=on` 时，成员可以给组织留下问题。维护人和所有者能看到问题，看不到是谁问的。退出或被移除时，提问自动撤回并清除文字。只要留下过提问，包括已撤回的，`044` 就不能退回，要停用请改 `ORG_LEARNING`。
- 本人报告过的问题关闭后，如果本人再次反馈仍然不对，问题会重新打开，同一次使用也算。以前要换一次使用才行。工具重复上报同一次不算。
- 问题重新打开时，上一次的处理结论会保留，本人和维护人都能看到。运行 `045` 之前已经被覆盖的结论找不回来。
- `my_affected_uses` 还会列出本人用过、之后有修订的工作，本人看过后可以登记结果。只有本人能看到，不会改动或重新交付旧工作。`ORG_LEARNING=off` 时不列出，也不登记。问题重新打开过或有人登记过以后，`045` 就不能退回，旧版服务可以在它上面运行。
- 组织暂停写入时，拒绝会写明“请不要重试，也不要申请更多权限”，并带 `org_writes_paused`。
- 停止自动查找时，智能体会说本人还有几个连接开着，不说名称。“我的连接”多了〔全部关闭自动查找〕，登录没有完成的连接会写明现在不能用。
- 通过辅助程序连接的智能体，可以在登录时带上自己在公开目录里的编号（`agent=`）。它只用来在页面上显示是哪个智能体，不影响任何权限。已有的连接没有编号，会一直保留到本人断开。服务镜像现在包含 `site/agents.json`。
- 同一个客户端重新连接时，原来的连接要等新的登录真正完成才结束。以前本人一点同意就结束。
- 同一个人在一小时内通过两个连接登记同一次采用，两条记录都保留，后一条标明可能重复，合计时只算一次。
- `046` 可以退回，退回后只丢失“可能重复”的标记和智能体编号。旧版服务可以在它上面运行。

其中允许用途和开始日期这两点，可以在迁移之前先查出会受影响的内容。下面的语句只读，只列组织、编号和原因，不显示正文。用 `psql "$MIGRATE_DATABASE_URL"` 执行，把结果告诉对应组织的所有者：

```sql
WITH RECURSIVE hit(org_id, type, id, revision, because, reason) AS (
  SELECT org_id, 'asset', asset_id, revision, asset_id || '@' || revision, CASE kind WHEN 'knowledge' THEN '从 ' || starts || ' 起才能使用' ELSE '不能再用于 ' || array_to_string(lost, '、') END
  FROM (SELECT v.org_id, v.asset_id, v.revision, v.kind, v.payload->>'valid_from' AS starts, ARRAY(SELECT p FROM unnest(l.purposes) p
          WHERE v.kind = 'resource' AND ((jsonb_typeof(d.details->'allowed_uses') = 'array' AND NOT d.details->'allowed_uses' ? p) OR NOT p = ANY(r.purposes))) AS lost
        FROM asset_versions v JOIN licenses l USING (org_id, license_id) LEFT JOIN asset_details d USING (org_id, asset_id, revision)
          LEFT JOIN licenses r ON r.org_id = v.org_id AND r.license_id = d.details->>'rights_ref' WHERE v.status = 'verified') x
  WHERE cardinality(lost) > 0 OR (kind = 'knowledge' AND as_deadline(starts) - CASE WHEN length(starts) = 10 THEN interval '1 day' ELSE interval '0' END > now())
  UNION SELECT l.org_id, l.src_type, l.src_id, l.src_rev, h.because, h.reason FROM hit h
    JOIN links l ON l.org_id = h.org_id AND l.dst_type = h.type AND l.dst_id = h.id AND l.dst_rev = h.revision AND l.requirement = 'required'
)
SELECT org_id, type, id || '@' || revision AS version, because, reason FROM hit ORDER BY 1, 4, 2, 3;
```

更新数据库结构挑人少、没有大导出的时候做。它遇到正在使用的表会让出来再试，正在用的人通常最多多等两三秒，它自己可能要几分钟。最后仍然失败时，重新运行同一条命令，它从停下的地方继续。

数据库平时不接受外部连接。每次从自己电脑连接（迁移、备份、第八节的语句），都要先临时加入出口 IP，用完移除。

`numInstances` 保持 1：请求额度记在进程内存里，多开一个实例，额度就翻一倍，重启后也会清零。

## 六、备份与恢复

Render 付费数据库自带按时间点恢复，保留天数以控制台为准。

**不论用哪种方式恢复，服务使用新库之前，都先运行 `bash scripts/operator.sh after-restore`**，先粘贴**新库**的 External Database URL，再粘贴出问题之前一直在用的**旧库**的；旧库已经打不开，就输入 `none`。备份之后被移除的人、断开的智能体和撤回的反馈，都会跟着旧数据回来；按时间点恢复的库还完全没有关上，不先处理，他们可以照常进入。这条命令：

1. 发现有服务正连着这个库就停下，什么都不改，防止误用在正式库上。
2. 库还没有关上时，输入 `close` 才继续：断开所有智能体和网页登录，作废邀请，暂停所有组织，清空大家给 A2A.FUN 团队的反馈文字（隐私政策说撤回后这里就没有了），补上缺少的迁移，再逐项读回核对。
3. 有旧库时，先和它比对，列出备份之后移除的成员、收回的权限、撤销的许可和授权、停用的版本、撤回的提案和提问、删除的组织和账号各有几项。输入 `again`，就在新库里照样再做一遍，然后重新比对，直到没有差别。它只会收紧，不会放宽；只有一种例外：新库里没有别的所有者时，旧库里现在的所有者会接手。旧库只被读取。旧库还有服务连着、不是同一个来源、或者比备份还旧，都会停下，不能启用。
4. 列出每个组织的所有者，邮箱只显示第一个字。备份之后才被移除、退出或收回所有者权限的人，输入他前面的数字，再输入 `remove`。他是唯一的所有者时，要写明接手的成员。拿不准的，先问这个组织的其他所有者。
5. 没有旧库时，输入 `ok` 以后还会逐个组织询问。先联系这个组织的人，问清楚现在的所有者是谁，再输入 `confirmed`；联系不上就直接按回车。只要还有一个组织没有确认，整个库就继续关着；已确认的会记下，再运行同一条命令只问剩下的。换一个恢复出来的库，或所有者变了，就要重新确认。
6. 全部正确，输入 `ok`。有旧库时，这时会再比对一次，还有差别就不能启用。没有看到“✓ 核对完了”，就不要让服务使用这个库；再运行一次可以接着做。

核对完以后，命令会记下这个库可以使用。**没有这条记录，服务不会在它上面启动**，所以漏掉这一步时，谁都进不去。记录不会跟着备份走：再恢复一次，就要再核对一次。

备份之后只是不再当所有者、人还在组织里的，输入数字时在后面加 `member`，例如 `2 member`。

一直在使用的库也可能对不上，例如升级了 PostgreSQL 的大版本。确定它没有恢复过，才运行 `bash scripts/operator.sh admit`。名字也变了的，只能用 `after-restore`。在原来的位置就地恢复到过去某个时间（自己管理 PostgreSQL 时才会这样做，Render 会新建一个库），名字和编号都不变，**服务认不出来**，要自己记得先运行 `after-restore`。

**给“旧库也打不开”做准备**：平时可以运行 `bash scripts/operator.sh keep-record`，存一份撤销清单。里面只有编号、状态和时间，没有姓名、标题和正文。和数据库、备份分开放，最多保留 30 天，每周换新的。恢复时输入 `none` 以后，再输入它的完整位置，就会照它重做撤销；它写好之后发生的事，仍要靠每个组织的人核对。文件不完整、来自别的服务，或比备份还旧，都不能用。

`forget-reports` 只清空反馈文字，`after-restore` 已经包含它。这些命令在本机试过，没有在 Render 上试过。

它在同一家服务商，所以每周再做一份自己的：

```bash
mkdir -p ~/a2a-backups                                             # 每次都放在同一个文件夹，在代码目录之外
f=~/a2a-backups/a2a-$(date +%F).dump
node scripts/backup.ts dump "$f"                                   # 使用 MIGRATE_DATABASE_URL
gpg --symmetric --cipher-algo AES256 "$f" && rm "$f"               # 加密，密码存进密码管理器；只留下 .gpg
```

**任何备份最多保留 30 天。** 隐私政策和注销组织的页面都写了这个数字，代码里是 `packages/domain/core/closing.ts` 的 `BACKUP_DAYS`。

- `dump` 做完以后，会删除同一个文件夹里 23 天以前的备份，因为等到下一次每周备份时，它们就超过 30 天了。它只看 `a2a-年-月-日.dump` 这样的文件名，加密后的 `.gpg` 也算，其他文件不动。
- 停下不再每周备份，或者把备份放在别的文件夹时，自己运行 `node scripts/backup.ts prune <文件夹>`，每周一次，直到里面没有旧的。
- 另一处的副本（例如对象存储）要设置 30 天后自动删除的规则。脚本删不到那里。
- Render 自己的恢复点只有 3 天或 7 天，手动导出保留 7 天，都比 30 天短（2026-12-26 查阅 [Render 的说明](https://render.com/docs/postgresql-backups)）。
- 30 天内删除过组织或账号，又用更早的备份恢复，恢复后要再删除一次。所以每次删除都记下编号和日期，见第八节。

- 需要本机装有 `pg_dump`，主版本不低于数据库。
- 备份只读取生产库：主人用一条只读的连接，借表上的规则 `backup_read` 读到所有组织，不再解除行级隔离。中途断开不会留下任何改动。服务的登录名用不了这条规则。
- 数据库结构还没有到 040 时没有这条规则，备份仍用旧办法：先解除“表主人也受行级隔离约束”，备份完再加上。中途断电或断线，约束会停在解除状态：服务的隔离不受影响，但要马上再运行一次备份，或把结构更新到 040，两者都会把约束加回去。
- 文件包含**所有组织的明文内容**，权限为仅本人可读。立即加密后存到另一处。
- 登录会话和 OAuth 令牌不在备份里。导出包默认最多保留 24 小时（`EXPORT_TTL`），不备份。

恢复到一个**新的空数据库**，主人登录名要与原来同名：

```bash
read -rs MIGRATE_DATABASE_URL && export MIGRATE_DATABASE_URL   # 新库的主人连接串，写法同第三节
gpg --output a2a-2026-12-24.dump --decrypt a2a-2026-12-24.dump.gpg
node scripts/backup.ts restore a2a-2026-12-24.dump && rm a2a-2026-12-24.dump
bash scripts/operator.sh after-restore                             # 核对每个组织的所有者
node scripts/service-login.ts
```

`restore` 最后要显示 `done. Checked: all … organizations are paused …`，并提醒还没有核对所有者。命令会在结束前重新读一遍数据库，核对所有组织确实已经暂停、旧的连接和邀请确实不能再用；有一项不是这样，就显示原因并以失败结束，这个库不能使用。备份来自哪个版本都一样，`040` 之前的也是。旧版的代码没有这项核对，所以恢复一律用最新的代码。

恢复后所有连接都已撤销，没用过的邀请全部作废，业务连接逐个暂停，所有组织的写入、导出和业务连接都处于暂停，并且**只有所有者能进入组织**。这是因为备份之后被移除的成员、被撤销的授权和许可会跟着备份一起回来。步骤：

1. 把服务指向新库，请每个组织的所有者重新登录。其他成员会看到“组织正在核对成员和授权，暂时只有所有者可以进入”。
2. 所有者逐项核对。和旧库比对过的，下面除了业务连接的密钥，都已经做好，看一遍即可；没有旧库可比对的，要把备份之后做过的重做一遍。备份之后才加入的成员都要重新邀请。暂停写入时这些操作仍可用：
   - 成员和权限：重新移除离开的人，重新收回权限。
   - 单独授权和许可：重新撤销。
   - 停用过的资料版本，暂停过的推荐：重新停用。
   - 撤回过的提案：请提交人重新撤回。
   - 撤回过的提问：文字会跟着备份回来。离开的人重新移除后，他的提问自动撤回。其他的，在第 3 步关闭 `access_paused` 以后请本人重新撤回；关闭 `writes_paused` 以后，也可以由维护人清除文字。
   - 业务连接：撤销过的重新撤销；换过密钥的先换一次密钥（旧密钥跟着备份回来了）。其余的核对后，用 `set_connector_state` 逐个恢复。
   - 邀请不用处理，已全部作废。仍要邀请的人，重新邀请。
3. 核对无误后，由所有者用 `set_org_controls` 依次关闭 `access_paused`、`writes_paused`、`exports_paused`、`connectors_paused`，每次都要在安全页面确认。

旧备份缺少的迁移会在恢复时自动补上。恢复中途失败时，命令会提示这个库不能使用：旧的连接可能仍然有效。把它整个删除，再恢复到另一个新的空库。

备份之后才被移除的**所有者**，在 `after-restore` 里处理：暂停挡不住所有者，所以要赶在服务使用新库之前。

### 用真实数据演练恢复

每季度一次，每次升级数据库结构之后也做一次。不花钱，用手机就能做。它在 Google Cloud Shell 里备份生产库，恢复到一个临时的 PostgreSQL，逐项核对，然后把两者都删掉。备份包含所有组织的真实内容，会在 Google 的这台电脑上停留几分钟，隐私政策写明了这一点：所以只在需要时做，做完看到“已删除”再离开，不要把备份复制到别处。生产库只被读取，结构须已更新到 040，否则命令会停下，不会改动生产库。整段粘贴：

```bash
cd ~/a2a 2>/dev/null || { git clone https://github.com/oviswang/a2a.git ~/a2a && cd ~/a2a; }
git pull --ff-only
bash scripts/operator.sh rehearse-restore
```

1. 屏幕显示一个 IP 地址。在 Render 打开数据库 `a2a-db`，在网络访问设置里加入它。
2. 复制 External Database URL，粘贴，按回车。粘贴的内容不会显示。
3. 等它结束。每项核对前面都应是 ✓，最后是“✓ 全部通过”和“✓ 备份和临时数据库已删除”。屏幕上只有数量、时间和结论，可以截图留存。
4. 回到 Render，删掉第 1 步加入的 IP。

有一项是 ✗，就不要依赖这种备份，先截图并查明原因。要中途停下，按 Ctrl-C，临时文件同样会删除。窗口被关掉时也会删；万一整台 Cloud Shell 被收回，临时目录不在它保留的主目录里，下次运行也会先清理。结果记在 [`reports/restore-rehearsal.md`](../reports/restore-rehearsal.md)。

改动代码之后，在本机运行 `make backup-demo` 和 `make rollback-demo`。后者还会用真实的登录和令牌，验证撤回的权限、邀请和业务连接在回退和恢复之后仍然无效。

## 七、回退

- **新增的组织学习功能**：把 `ORG_LEARNING` 改成 `off`（两处，见第一节）并重新部署就够了，不用退代码，也不用退结构。这是首选。
- **给 A2A.FUN 团队的反馈**：把 `PLATFORM_FEEDBACK` 改成 `off`（两处）并重新部署就够了。退到 `049` 之前的代码也可以：本机试过，旧版在新结构上照常运行，但 `/do/platform` 和 `/do/team` 都没有了，本人暂时不能撤回，过期的反馈也不会清理，所以要尽快换回来。这期间要删除账号（第八节），请在**新版**的代码目录运行 `delete-account`，或者等换回新版以后再做：旧版的命令不认识反馈，会留下这个人写的文字，却报告已经删除。万一已经用旧版删除了，新版服务运行以后，每 6 小时一次的清理会删掉它们。退之前已准备好、还没有确认的反馈会显示“服务暂时出错”，不会送出，24 小时后到期。
- **只退代码**：在 Render 选上一次成功的部署回退。新增的表和列会保留，不影响旧代码。有三个例外。一是旧代码不认识个人对自动查找的同意，只看组织的开关。退到 030 之前的代码时，请先为所有组织关闭这个开关（命令见下），否则没有同意过的人也会被自动查找。二是 2026-12-25 起，有些智能体用客户端密钥注册；退到更早的代码后它们连不上，换回新代码才恢复。三是 `044` 之前的代码不认识成员留下的问题：没有人能看到、撤回或清除它们，有人退出或被移除时也不会自动撤回。本机试过：旧代码运行时离开的人，问题和原文都还在，换回新代码也不会补撤。所以只要有人留下过问题，就先用上面的开关，不要退到旧代码；已经退了，就尽快换回来，期间请所有者先不要移除成员。**等待中的提案也一样**：旧版服务在 `047` 之后的结构上运行时，不论是更新数据库以后、新版还没运行，还是退回了旧代码，这时离开或被移除的人，等待审核的提案和它的文字都会留下，换回新代码也不会补撤（本机等了 70 秒，还在）。发现有这样的提案，由维护人拒绝它，文字就会清除。旧代码也不认识停止写入的开关（第八节），所以停写期间不要退代码。
- **连结构一起退**：先停止写入（见下一节）并备份，在**新版**代码目录运行 `node scripts/migrate.ts down <步数>`，再部署旧版。退掉的表里的数据会丢失，所以优先只退代码。有人留下过问题后，`044` 会拒绝退回；有问题重新打开过，或登记过复查后，`045` 会拒绝退回；`ORG_LEARNING` 一直是 `off` 时也会这样，因为重新打开问题不归它管。这是有意的：不为了回退删除真实内容。有人写过反馈后，`049` 会拒绝退回，撤回的也算，直到 30 天后空行被清理。`046`、`047` 和 `048` 可以退回；`047` 清除过的提案文字、删掉的邀请和记录不会回来，退回期间也不再按期删除，所以要尽快升回来。退回是一步一步做的：中途有一步被拒绝时，它前面较新的几步已经退掉了，服务可能因此出错或不再启动。这时马上运行 `node scripts/migrate.ts up` 升回来，再改用上面的开关或只退代码；被退掉的那几步里的数据找不回来。退到 030 之前也要先关闭上面说的开关。例如从 031 退到 022（7 步）会丢失：每个人对自动查找的同意及其记录（再升级后都是关闭）、恢复旧版本的记录、泄露样本的登记、复验日期及其记录、人工检查记录、渠道数据、拆分问题和回访结果；“仅可调用”的方法会变成受限资料，不会公开。
- 先在本机运行 `make rollback-demo`。

退到 030 之前，用 `psql "$MIGRATE_DATABASE_URL"` 执行下面整段。只写中间一行没有用：这张表对它的所有者也按行隔离，会显示 `UPDATE 0`，什么也没有改。

```sql
BEGIN;
ALTER TABLE orgs NO FORCE ROW LEVEL SECURITY;
UPDATE orgs SET auto_suggest=false;
ALTER TABLE orgs FORCE ROW LEVEL SECURITY;
COMMIT;
```

`UPDATE` 后面的数字应等于组织的总数。不是这样就不要回退，先查明原因。换回新代码后，由各组织的所有者在 `/connections` 页面重新开启。

## 八、紧急停止

| 情况 | 做法 | 影响 |
|---|---|---|
| 一个组织出问题 | 组织所有者暂停写入、导出或业务连接 | 只影响这个组织，读取照常 |
| 一类客户端查找得太多，或结果用得不对 | 把它写进 `LOOKUP_OFF_FOR`，见下 | 只停这类客户端的自动查找和自动登记。本人开口查找照常 |
| 组织学习的新增功能出问题 | 在 Render 的 Environment 里把 `ORG_LEARNING` 改成 `off`，保存后重新部署；再把 `render.yaml` 里的也改成 `off`，见第一节 | 只停新增的动作。加入、查找、共享、阅读、撤回和导出照常，不删除任何内容 |
| 给 A2A.FUN 团队的反馈出问题，或收到太多 | 把 `PLATFORM_FEEDBACK` 改成 `off`，Render 和 `render.yaml` 两处，重新部署。只停一个组织的，由它的所有者在 `/do` 的“设置和记录”或“我的连接”选“不允许成员反馈” | 只停止送出新的。查看、再试、撤回和团队的答复照常 |
| 停止整个服务的写入 | `bash scripts/operator.sh stop-writes`，见下 | 新内容一律拒绝。登录、阅读和收回权限照常 |
| 全部停止 | 在 Render 暂停服务；怀疑连接串泄漏时，再执行 `ALTER ROLE a2a_service NOLOGIN` | 全部中断 |
| 一个账号违反条款，或被别人盗用 | 见下面“暂停一个账号或组织” | 只停这个人。内容不删除，可以恢复 |
| 一个组织违反条款 | 见下面“暂停一个账号或组织” | 这个组织的所有人都进不去，所有者也不行。内容不删除，可以恢复 |
| 怀疑登录令牌泄漏 | 主人执行 `UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=now() WHERE status='active'` | 每个人都要重新授权 |
| 怀疑 `CONNECTOR_MASTER_KEY` 泄漏 | 更换后重新部署 | 所有业务连接的密钥立即作废，要逐个换发 |

表中的 SQL 用 `psql "$MIGRATE_DATABASE_URL"` 执行。

### 暂停一个账号或组织

用 `psql "$MIGRATE_DATABASE_URL"` 执行整段，先把编号换成真的。每段最后一条语句会显示结果，**数字是 0 就是没有做到**：检查编号，不要当作已经暂停。`tests/integration/promises.test.ts` 会照这里的原文执行这四段。

暂停一个账号。它的登录、智能体和令牌立即失效。他再登录时，会得到一个空的新账号，进不了原来的组织：

```sql
-- pause account
BEGIN;
UPDATE users SET issuer='paused:'||issuer WHERE id='user_EXAMPLE' AND issuer NOT LIKE 'paused:%';
DELETE FROM web_sessions WHERE user_id='user_EXAMPLE';
DELETE FROM oauth_store WHERE grant_id IN (SELECT grant_id FROM connections WHERE user_id='user_EXAMPLE') OR payload->>'accountId'='user_EXAMPLE';
UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=now() WHERE user_id='user_EXAMPLE' AND status='active';
SELECT count(*) AS paused FROM users WHERE id='user_EXAMPLE' AND issuer LIKE 'paused:%';
COMMIT;
```

恢复一个账号。暂停期间他如果又登录过，那个空的新账号会让开。每个智能体都要重新连接：

```sql
-- resume account
BEGIN;
UPDATE users n SET issuer='replaced:'||n.id||':'||n.issuer FROM users u WHERE u.id='user_EXAMPLE' AND u.issuer='paused:'||n.issuer AND n.subject=u.subject;
UPDATE users SET issuer=substr(issuer,8) WHERE id='user_EXAMPLE' AND issuer LIKE 'paused:%';
SELECT count(*) AS resumed FROM users WHERE id='user_EXAMPLE' AND issuer NOT LIKE 'paused:%';
COMMIT;
```

暂停一个组织。2000 年 1 月 1 日这个日期是记号，恢复时靠它认出是谁，所以不要改：

```sql
-- pause organization
BEGIN;
SELECT set_config('app.org','org_EXAMPLE',true);
UPDATE orgs SET access_paused=true, writes_paused=true, exports_paused=true, connectors_paused=true WHERE id='org_EXAMPLE';
UPDATE invitations SET status='revoked' WHERE org_id='org_EXAMPLE' AND status='pending';
UPDATE memberships SET status='removed', ended_at='2000-01-01 00:00Z' WHERE org_id='org_EXAMPLE' AND status='active';
SELECT count(*) AS paused FROM memberships WHERE org_id='org_EXAMPLE' AND ended_at='2000-01-01 00:00Z';
COMMIT;
```

恢复一个组织。成员回来以后只有所有者能进入，由所有者用 `set_org_controls` 逐项解除暂停。未使用的邀请要重新发：

```sql
-- resume organization
BEGIN;
SELECT set_config('app.org','org_EXAMPLE',true);
UPDATE memberships SET status='active', ended_at=NULL WHERE org_id='org_EXAMPLE' AND ended_at='2000-01-01 00:00Z';
SELECT count(*) AS resumed FROM memberships WHERE org_id='org_EXAMPLE' AND status='active';
COMMIT;
```

### 删除一个组织或账号

两个命令都先列出会删除什么，输入 `delete` 才执行，之后不能恢复。在 Google Cloud Shell 里先取得最新的代码，做法同“停止和恢复写入”。

- **组织**：`bash scripts/operator.sh delete-org`。所有者在页面上确认注销，并且他选定的保留期满以后才能删除。到期时手机会收到 `closure.due`，带组织编号，每周再提醒一次，直到删除或取消；`status` 也会列出。它一次删除这个组织的全部内容，删完重新核对一遍，有一行没有删掉就全部退回。成员的账号和他们的其他组织不受影响。
- **账号**：`bash scripts/operator.sh delete-account`，输入本人的邮箱或账号编号。先确认提出要求的就是本人：请他用这个 Google 账号的邮箱回信。命令先按本人退出的同样规则替他退出每个组织，再删除名字、邮箱、Google 账号编号、登录、智能体和邀请。组织已接受的内容和反馈保留，名字换成 `deleted-` 加几个字符。他写给 A2A.FUN 团队的反馈一起删除；其中有正在处理的，命令会写出任务编号，照它说的停下那项工作，或者只按其他人的反馈继续。他是某个组织最后一位所有者时，命令会停下，先由他把权限交给别人或注销那个组织。
- **记下编号和日期**，和备份放在同一处，但不要记名字和邮箱。用更早的备份恢复以后，要照着再删一次。
- 不要自己写 `DELETE`。所有组织的表对主人也按行隔离，会显示 `DELETE 0`，什么也没有删除，也不报错。

### 不再向一类客户端提议定时查看

有的智能体的定时任务连不上 A2A.FUN。在 Render 的 Environment 里填 `SCHEDULES_OFF_FOR`，写法和 `LOOKUP_OFF_FOR` 相同。以后不再让这类智能体提议，已经设好的不受影响。

### 停止一类客户端的自动查找

在 Render 的 Environment 里填 `LOOKUP_OFF_FOR`，多类用逗号隔开，例如 `codex,cursor`。可以填 `claude_code`、`codex`、`muse`、`cursor`、`chatgpt`、`other`。写错时服务不启动，旧的部署继续运行。保存后会重新部署，全程不改动任何人的同意。

1. 填好并保存，等部署完成。
2. 用这类客户端问一次“我的 A2A.FUN 连接是什么状态”，`automatic_lookup` 里应有 `paused: true`；`/connections` 页面的这一行也会写明。
3. 把这类客户端的接入说明从网站上取下，直到恢复，不然新的人照着做会以为没有接好。
4. 恢复：清空这一项并保存。只有本人和组织都同意过的连接会重新自动查找，不会多出别的。

客户端的类别是它自己报的名字，所以这是一个刹车，不是防护：要挡住某个连接，请本人或所有者断开它。已经打开的旧对话还带着原来的说明，它再查找时会收到拒绝并直接继续工作。

本机演练：`node --test tests/integration/lookup-limits.test.ts`，其中一项停下一类客户端，核对其他客户端照常，再恢复。托管平台上**没有演练过**。

### 停止和恢复写入

不用部署，也不用重启。用手机时，在 Google Cloud Shell 里整段粘贴。前两行取得最新的代码，旧的目录里没有这个命令：

```bash
cd ~/a2a 2>/dev/null || { git clone https://github.com/oviswang/a2a.git ~/a2a && cd ~/a2a; }
git pull --ff-only
bash scripts/operator.sh stop-writes
```

只显示“用法：……”而且里面没有 `stop-writes`，说明代码目录还是旧的，写入没有停止。显示“数据库还没有这个开关”，说明第五节的更新还没有做，这时要停止写入，只能在 Render 暂停服务。所以每次发布后，先在同一个窗口运行一次 `bash scripts/operator.sh status`，确认这条路走得通。

按提示在 Render 加入显示的 IP，粘贴 External Database URL，按回车。看到“✓ 全服务写入已停止”才算完成：这时，之前已经开始的写入都已结束，新的写入一律被拒绝。如果显示仍有写入没有结束，就再运行一次；还是这样，就在 Render 重启服务。最后从 Render 删掉那个 IP。

| 停止期间 | |
|---|---|
| 会被拒绝 | 共享、提案、给 A2A.FUN 团队的新反馈、复验、批准、设为推荐、反馈、使用记录、邀请、创建或加入组织、扩大权限或许可、申请和下载导出、业务回执；也包括重新打开：恢复业务连接或更换它的密钥、解除组织的暂停、开启自动功能 |
| 照常 | 登录、更新令牌、连接新客户端、查找、推荐、阅读 |
| 照常 | 撤销授权、停用版本、暂停推荐、移除成员、收回权限、断开连接、撤回提案、取消共享、暂停或撤销业务连接、暂停组织的写入或导出、退出和关闭组织；对自己反馈的“现在好了”“还是不对”和撤回，以及团队在 `/do/team` 的答复 |

- 智能体收到 `UNAVAILABLE`，原因是 `service_writes_stopped`，附中英文说明，并注明不要自动重试。确认页显示同样的说明，没有批准按钮。
- 停止前准备好或已经批准的操作不会执行，也不会作废。恢复后，在确认的有效期内可以继续：分享、修改建议和提问是 24 小时，其他默认 10 分钟（`CONFIRM_TTL_MINUTES`）；过期的要重新发起。
- 业务系统发来的回执得到 `503`，要由业务系统在恢复后重发。
- 已经排队的导出和回执处理会等待，恢复后自动继续。

恢复：`bash scripts/operator.sh resume-writes`。查看是否停止：`bash scripts/operator.sh status`。每次停止和恢复的时间都留在表 `write_stops` 里。

开关只能用数据库主人的连接串改。服务自己的登录名只能读，成员和智能体没有任何操作能改它。

**停止期间不要回退到没有这个开关的旧版本**：旧代码不看开关，会恢复写入。服务代码和数据库结构都在 038 或更高版本时，开关才有效。要连结构一起退到 038 之前，就改为在 Render 暂停服务。

停用过登录名时，用 `ALTER ROLE a2a_service LOGIN` 恢复。更换服务密码：再运行一次 `scripts/service-login.ts`，更新 `DATABASE_URL` 并重新部署。密码只用字母和数字，免得写进连接串时出错。

## 九、日志与告警

服务的事件日志每行一个 JSON，只含名称、代码和编号，不含内容、参数或令牌。启动失败的原因是普通文字，只写配置项名称或错误代码。

两条路互不依赖，**两条都要设**：

### 1. 服务把严重事件发到手机

以免费的 ntfy 为例，在手机上：

1. 安装 App “ntfy”，允许通知。
2. 点加号，订阅一个主题。主题名自己编，要长而无规律，例如 30 个随机字母和数字，可以用密码管理器生成。**知道主题名的人都能看到消息，也能往里面发**，所以把它当密码保管。
3. 在 Google Cloud Shell 里运行 `bash scripts/operator.sh test-alert`，粘贴 `https://ntfy.sh/你的主题名`，按回车。手机上应收到带 `test` 的消息。
4. 在 Render 打开服务 a2a-api 的 Environment，加入 `ALERT_WEBHOOK_URL`，值是同一个地址，保存并重新部署。
5. 部署后约半分钟，手机上应收到 `service.started`。没有收到，就看日志里有没有 `alert.not_delivered`。

也可以填 Slack、Discord 或 Google Chat 的“传入网络钩子”地址，或 Telegram 机器人的 `sendMessage` 地址（带 `?chat_id=`）。必须以 `https://` 开头，使用公开的域名；指向内部网络的地址会被拒绝，也不会跟随跳转。不填则只写日志。

消息只有事件名、次数、时间和组织编号。隐私政策写明了这一点，换别的接收服务时也不要多发。同一事件先发一次，之后每 15 分钟最多汇总一次。送不到时会留着再试，不影响服务。

| 事件 | 含义 | 何时发到手机 |
|---|---|---|
| `service.started` | 服务启动了。不是你在部署，就说明它重启过 | 每次 |
| `service.crashed` | 服务意外退出，Render 会重新启动它 | 每次 |
| `access.alert` | 一个连接在一分钟内被拒绝超过 30 次，可能在试探。日志里带连接和组织编号 | 每次 |
| `op.failed` 且 `code` 为 `INTERNAL`，以及 `http.failed`、`web.failed` | 服务出错 | 每次 |
| `op.failed` 且 `code` 为 `UNAVAILABLE` | 这次没有答复，不是被拒绝。`phase` 为 `connection`：等不到数据库连接；为 `work`：查询超时 | 不发，只在日志里 |
| `oauth.server_error` | 授权出错，客户端可能无法登录或更新令牌 | 每次 |
| `job.failed` 且 `attempts` 达到 5 | 后台任务已放弃，等待人工处理，见下 | 每次 |
| `job.loop_failed` | 一项定时工作做不下去，多半是数据库有问题。`loop` 说明是哪一项 | 连续第 3 次失败起 |
| `db.idle_error` | 数据库连接有问题。`code` 为 `POOL_FULL` 时，是连接全被占用 | 15 分钟内 3 次起 |
| `service.busy` | 所有位置都被占用，有人等了 20 秒仍没有轮到，或排队已满。先看数据库是否变慢 | 每次 |
| `export.content_blocked` | 导出包里查出不该有的内容，已停止发放，要人工查原因 | 每次 |
| `login.discovery_failed` | 登录服务连不上 | 每次 |
| `login.failed` | 登录服务故障，或有人在尝试 | 15 分钟内 10 次起 |
| `receipt.refused` | 业务回执被拒，可能是密钥或字段不对 | 15 分钟内 20 次起 |
| `closure.due` | 一个组织的保留期已满，等你删除，见第八节“删除一个组织或账号” | 到期时，之后每周一次 |
| `report.private` | 有人向 A2A.FUN 团队报告了安全问题，或者说安全问题还是不对。打开 `/do`，见 [feedback-week.md](feedback-week.md) | 马上，之后每天一次，直到答复 |
| `report.week` | 有反馈等团队处理。只算这个星期一之前就在的 | 星期一早上 9 点（新加坡时间）起，每周一次 |
| `attention.skipped` | 有事等人处理，但没能告诉他的智能体，多半是数据库慢或出错 | 15 分钟内 3 次起 |
| `limit.reached` | 达到上限。`limit` 说明是哪一种，`turns` 是同时运行的上限，见下 | 不发，只写日志 |
| `oauth.request_failed`、`alert.not_delivered` | 一次授权请求没有完成；告警没有送达 | 不发，只写日志 |
| `oauth.not_extended`、`oauth.not_taken_over` | 令牌已经发出，但授权没有延长（下一次更新令牌时会再试），或同一个智能体的旧连接还在。旧连接可以由本人在“我的连接”断开 | 不发，只写日志 |
| `mcp.connection_unread` | 没能读到连接的设置，这次给出的是通用的说明 | 不发，只写日志 |
| `export.discard_failed` | 被拦下的导出文件这一次没有删掉，后台任务会再删。那也失败时会有 `job.failed` | 不发，只写日志 |
| `usage.flush_failed`、`service.stopping` | 停止服务时没有写下最后的用量；服务正在停止 | 不发，只写日志 |

### 2. 从外面检查服务还在不在

服务停了就发不出告警，所以由 GitHub 每 15 分钟检查一次 `/healthz` 和 `/readyz`（`.github/workflows/health.yml`）。失败时 GitHub 发邮件。它不需要任何密钥。在手机上：

1. 把这个文件合并到仓库的默认分支。在其他分支上，定时检查不会运行。
2. 打开 GitHub 仓库的 Actions 页，选 health，点 Run workflow，看到绿色对勾。
3. 在 GitHub 的 Settings → Notifications → Actions 里打开邮件通知，并在手机邮箱里允许通知。邮件只发给最后修改这个定时设置的人。这个文件如果是别人或自动工具提交的，就在 GitHub 上打开它，把 `cron` 里的一个分钟数改一下并提交，邮件才会发给你。

GitHub 的定时可能晚几分钟到几十分钟。公开仓库连续 60 天没有改动时，GitHub 会停用定时检查并先发邮件提醒，到 Actions 页点一下启用即可。

### 放弃的后台任务

一项任务最多尝试 5 次，间隔越来越长，之后停下等人处理；进程中途退出也算一次。`bash scripts/operator.sh status` 列出组织编号、任务名和错误代码。查明原因后，用 `bash scripts/operator.sh retry-jobs` 重新排队。放弃的导出（`export.build`）除外：放弃时它已经结束，要请组织的所有者重新申请导出，它在列表里再留 30 天。

过期的登录、确认、令牌、导出文件和下载凭据每分钟清理一次。结束满 30 天的会话、幂等记录、未批准的确认和已完成的导出、回执任务每 6 小时清理一次。同时删除到期满 30 天的邀请，以及满 365 天的操作记录（谁读过、用过哪个版本）；谁批准或停用了哪个版本、为什么停用一直保留，已使用的确认也不删。操作记录只有运营方能在数据库里看到，用来查明故障、滥用和独立评审是否真的独立，不要用它评价员工。清理失败时一分钟后重试，之后间隔越来越长；`status` 会显示最近一次完成的时间。

### 上限

每分钟的次数在进程内计数，重启后清零：

| 对象 | 每分钟 |
|---|---|
| 一个连接 / 一个人的全部连接 / 一个组织 | 300 / 600 / 1500。见下 |
| 一个网络地址：登录页、授权页 | 各 120 |
| 一个网络地址：其他网页 | 360 |
| 一个网络地址：注册客户端 | 30 |
| 一个网络地址：换取或更新令牌 | 600，其中被拒绝的最多 120 |
| 一个网络地址：无效令牌 | 360 |

同时运行的操作也有上限，网页操作和业务回执算在内：一个人（不论有几个组织）4 个，一个组织 4 个，全部加起来 8 个。其余排队：一个人或一个组织最多 40 个在等，再多就拒绝；等满 20 秒没有轮到，会收到可以重试的 `UNAVAILABLE`。智能体自己发起的查找例外：从收到请求起最多 4 秒，见第五节。被截断的查找在日志里是 `op.failed`，带操作名和代码，不带人和组织。服务共有 12 个数据库连接，剩下的留给登录、令牌、健康检查和后台任务，所以操作全堵住时，这些仍然可用。

ChatGPT、Claude 等托管客户端让所有用户从少数几个地址连接，所以成功更新令牌的额度比猜测高得多，已登录的调用不按地址限制。一个 IPv6 `/64` 网段算一个地址。

## 十、费用

约数，**付款前请核对官方价格页**：[Render](https://render.com/pricing)、[Cloudflare R2](https://developers.cloudflare.com/r2/pricing/)、[Vercel](https://vercel.com/pricing)。

| 项目 | 约每月 |
|---|---|
| Render 服务（Starter） | 7 美元 |
| Render 数据库（Basic 1 GB） | 20 美元，另计存储 |
| Cloudflare R2 | 导出包很小，通常在免费额度内 |
| 模型评测 | 0。`EVAL_MAX_CALLS` 和 `EVAL_MAX_COST_MINOR` 只要有一项为 0，就不能登记评测计划，也就不能登记真实的工作方式试验，智能体不会看到这些工具。要做试验，先把两项都设为大于 0 的上限，再重新部署；做完改回 0 |

`ORG_STORAGE_MB` 限制每个组织的存储量，单位 MB。生产环境不填时为 100，填 0 为不限。每次写入马上计入，每小时按实际存储核正一次；算出来已满的组织，五分钟后就会重新核对。已满时，业务系统送来的回执会收到 503，由对方稍后重发。算的是内容本身，数据库文件连同索引大约是它的 2.5 倍。谁能创建组织、每人能建几个，见第一节。
