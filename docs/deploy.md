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

第一节的 `OAUTH_JWKS`、第三节第 3、4 步，以及需要个人端的操作，可以在 Google Cloud Shell（网页命令行）里完成。脚本会检查连接串、加上加密参数，并把结果换成内部主机名；机密只写进临时文件，不显示在屏幕上：

```bash
git clone https://github.com/oviswang/a2a.git && cd a2a
bash scripts/operator.sh keys     # 得到 OAUTH_JWKS
bash scripts/operator.sh db       # 建表，得到服务用的 DATABASE_URL
bash scripts/operator.sh upgrade  # 发布新版服务之前，更新数据库结构
bash scripts/operator.sh claude   # 启动带个人端的 Claude Code，用来导出、邀请成员
```

`claude` 只装验证过的 Claude Code 版本，都放在主目录里，断开后再运行同一条命令就能继续。A2A.FUN 同意授权后，手机会显示无法访问 `127.0.0.1`，这是正常的：把地址栏里的完整地址粘贴回命令行。信任文件夹和本机批准的画面要用方向键；手机键盘没有时，在 Cloud Shell 点 **+** 开第二个窗口，运行 `bash ~/a2a/scripts/operator.sh down`（还有 `up`、`left`、`right`、`enter`、`esc`），就会在 Claude Code 里按下那个键。要发送内容时，它会先停下来：在第二个窗口运行 `bash ~/a2a/scripts/operator.sh allow`，看完整内容，输入“同意”，再回去说“继续”。要清理时，说“删除 A2A 的所有本机内容”，再运行 `claude auth logout`，最后删掉 `~/.a2a-claude`、`~/.a2a-companion`、`~/a2a-work`。

2026-12-25 在真实的 Cloud Shell 和安卓手机上走通过：两次登录、选择组织、新建许可、接纳提案、导出、从 R2 下载，离线校验与回执一致。内容是虚构的，只有一个人参与。邀请成员没有在这条路上试过；`allow` 是这次之后改的，只在本机测过。

`render.yaml` 里的数据库是试运行用的最小档，正式使用前在 Render 升级到 `0.5c-1g`。硬盘是 15 GB，按 GB 计费，只能加大不能缩小；快用满时要及时加大。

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

**决定谁能创建组织。** `ORG_CREATION` 没有默认值，不填服务就不启动：

- `open`：任何能登录的人都能创建。
- `closed`：谁都不能创建，只能受邀加入。
- 名单：用逗号分开的邮箱或整个域名，例如 `mei@公司域名,公司域名`。只核对登录服务验证过的邮箱。不要填公共邮箱的域名，那等于对所有人开放。

试运行时先填运营者和试点负责人的邮箱，对外开放时改成 `open`。每人最多创建 `MAX_ORGS_PER_PERSON` 个组织，默认 5 个。`ORG_STORAGE_MB` 按组织计算，所以没有这个上限，一个人可以靠多建组织绕过它。改了以后要重新部署，已有的组织不受影响。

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

1. `make test` 和 `make acceptance` 通过。
2. 先做一次备份（见下一节）。
3. 如有新迁移，先更新数据库结构：`bash scripts/operator.sh upgrade`，或用主人的连接串运行 `migrate.ts up`。服务的登录名和连接串不变，不要重新运行 `operator.sh db`，它会换掉服务的密码。旧版服务会继续在新结构上运行，所以迁移要兼容上一版。
4. 手动触发部署，再做第四节的检查。

从 022 升级到 035 不改动任何内容和许可，旧资料照常可读可用，只有下面几点不同。请先告诉各组织的所有者：

- 资源登记的授权依据如果是本组织一份已撤销或已过期的许可，运行迁移后，这项资源和依赖它的内容会立即停用。
- 一个版本有更新的已批准版本，而新版后来被停用时，旧版不再自动推荐，除非维护人推荐的就是旧版，或者重新确认了旧版。
- 资源以及需要它的内容，只能用于资源登记的允许用途和它的授权依据都允许的用途。以前只看内容本身的许可。
- 开始日期还没到的规则（知识），以及需要它的内容，到那一天才能使用。以前批准后就能用。
- 没有通过独立复验、或有未关闭严重问题的单份资料，不能再登记采用，正在使用的任务会收到停用提示。
- 还在等待审核的提案，如果缺少新要求的内容（例如“决定”的理由和依据、失败记录的重现引用），不能直接接纳，要退回补齐后重新提交。
- 批准和更改推荐的要求更严：必过用例要两位评审人，已知的失败样本要重新测过。已经批准的不受影响，除非之后又关联了严重反例。
- 智能体在工作时自动查找组织的方法，现在要两边都同意：本人对这个客户端同意过，并且组织开着 `auto_suggest`。已有的连接一律是关闭，所以以前开过这个开关的组织，自动查找会先停下，直到每个人在 `/connections` 页面开启，或重新授权时勾选。本人开口查找不受影响。
- 登记采用（`report_use`）也按这两个条件：没有同意时，智能体要先问本人，再用 `explicit:true` 登记。已经打开的旧对话和旧版 Companion 不知道这一点，会收到说明原因的拒绝；请更新 Companion。
- 每次同意和关闭自动查找都会留下记录（`lookup_agreements`，只追加）。邀请会显示邀请人的登录邮箱；之前发出的邀请没有这一项。
- 已有组织的 `auto_suggest` 保持原值。之后新建的组织默认开启，创建前的预览会写明，所有者随时可以在 `/connections` 页面或用 `set_org_controls` 关闭。没有 Companion 的所有者也能在这个页面开启和关闭。
- 授权页面多了两种选择：接受发给本人的邀请并直接用这个组织，或创建新组织。以前要先选“暂时不使用组织”、在对话里接受邀请、再授权一次。已有的连接不变。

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

Render 付费数据库自带按时间点恢复，保留天数以控制台为准。它在同一家服务商，所以每周再做一份自己的：

```bash
node scripts/backup.ts dump a2a-$(date +%F).dump      # 使用 MIGRATE_DATABASE_URL
```

- 需要本机装有 `pg_dump`，主版本不低于数据库。
- 备份只读取生产库：主人用一条只读的连接，借表上的规则 `backup_read` 读到所有组织，不再解除行级隔离。中途断开不会留下任何改动。服务的登录名用不了这条规则。
- 数据库结构还没有到 040 时没有这条规则，备份仍用旧办法：先解除“表主人也受行级隔离约束”，备份完再加上。中途断电或断线，约束会停在解除状态：服务的隔离不受影响，但要马上再运行一次备份，或把结构更新到 040，两者都会把约束加回去。
- 文件包含**所有组织的明文内容**，权限为仅本人可读。立即加密后存到另一处，并按保留期删除。组织注销时，备份也要按约定处理。
- 登录会话和 OAuth 令牌不在备份里。导出包默认最多保留 24 小时（`EXPORT_TTL`），不备份。

恢复到一个**新的空数据库**，主人登录名要与原来同名：

```bash
read -rs MIGRATE_DATABASE_URL && export MIGRATE_DATABASE_URL   # 新库的主人连接串，写法同第三节
node scripts/backup.ts restore a2a-2026-12-24.dump
node scripts/service-login.ts
```

恢复后所有连接都已撤销，没用过的邀请全部作废，业务连接逐个暂停，所有组织的写入、导出和业务连接都处于暂停，并且**只有所有者能进入组织**。这是因为备份之后被移除的成员、被撤销的授权和许可会跟着备份一起回来。步骤：

1. 把服务指向新库，请每个组织的所有者重新登录。其他成员会看到“组织正在核对成员和授权，暂时只有所有者可以进入”。
2. 所有者逐项核对，把备份之后做过的重做一遍。暂停写入时这些操作仍可用：
   - 成员和权限：重新移除离开的人，重新收回权限。
   - 单独授权和许可：重新撤销。
   - 停用过的资料版本，暂停过的推荐：重新停用。
   - 撤回过的提案：请提交人重新撤回。
   - 业务连接：撤销过的重新撤销；换过密钥的先换一次密钥（旧密钥跟着备份回来了）。其余的核对后，用 `set_connector_state` 逐个恢复。
   - 邀请不用处理，已全部作废。仍要邀请的人，重新邀请。
3. 核对无误后，由所有者用 `set_org_controls` 依次关闭 `access_paused`、`writes_paused`、`exports_paused`、`connectors_paused`，每次都要在安全页面确认。

旧备份缺少的迁移会在恢复时自动补上。恢复中途失败时，命令会提示这个库不能使用：旧的连接可能仍然有效。把它整个删除，再恢复到另一个新的空库。

注意：备份之后才被移除的**所有者**也会恢复为所有者，能够进入。遇到这种情况，先由运营方在指向新库之前处理，不要直接开放。

### 用真实数据演练恢复

每季度一次，每次升级数据库结构之后也做一次。不花钱，用手机就能做。它在 Google Cloud Shell 里备份生产库，恢复到一个临时的 PostgreSQL，逐项核对，然后把两者都删掉。生产库只被读取，结构须已更新到 040，否则命令会停下，不会改动生产库。整段粘贴：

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

- **只退代码**：在 Render 选上一次成功的部署回退。新增的表和列会保留，不影响旧代码。有两个例外。一是旧代码不认识个人对自动查找的同意，只看组织的开关。退到 030 之前的代码时，请先为所有组织关闭这个开关（命令见下），否则没有同意过的人也会被自动查找。二是 2026-12-25 起，有些智能体用客户端密钥注册；退到更早的代码后它们连不上，换回新代码才恢复。
- **连结构一起退**：先停止写入（见下一节）并备份，在**新版**代码目录运行 `node scripts/migrate.ts down <步数>`，再部署旧版。退掉的表里的数据会丢失，所以优先只退代码。退到 030 之前也要先关闭上面说的开关。例如从 031 退到 022（7 步）会丢失：每个人对自动查找的同意及其记录（再升级后都是关闭）、恢复旧版本的记录、泄露样本的登记、复验日期及其记录、人工检查记录、渠道数据、拆分问题和回访结果；“仅可调用”的方法会变成受限资料，不会公开。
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
| 停止所有写入 | 主人执行 `ALTER ROLE a2a_service SET default_transaction_read_only = on`，再重启服务 | 查找还能用约 15 分钟，之后登录令牌无法更新，也不能新登录。读取正文、接收推荐和下载会立即停止，因为它们要写入访问记录 |
| 全部停止 | 在 Render 暂停服务；怀疑连接串泄漏时，再执行 `ALTER ROLE a2a_service NOLOGIN` | 全部中断 |
| 怀疑登录令牌泄漏 | 主人执行 `UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=now() WHERE status='active'` | 每个人都要重新授权 |
| 怀疑 `CONNECTOR_MASTER_KEY` 泄漏 | 更换后重新部署 | 所有业务连接的密钥立即作废，要逐个换发 |

这些语句用 `psql "$MIGRATE_DATABASE_URL"` 执行。它们在本机试过，还没有在 Render 上演练过。

恢复写入：`ALTER ROLE a2a_service RESET default_transaction_read_only`，再重启服务。停用过登录名时，另外执行 `ALTER ROLE a2a_service LOGIN`。

更换服务密码：再运行一次 `scripts/service-login.ts`，更新 `DATABASE_URL` 并重新部署。密码只用字母和数字，免得写进连接串时出错。

## 九、日志与告警

服务的事件日志每行一个 JSON，只含名称、代码和编号，不含内容、参数或令牌。启动失败的原因是普通文字，只写配置项名称。服务自己不会发出告警，要在日志平台里设置，并指定接收人：

| 事件 | 含义 |
|---|---|
| `access.alert` | 一个连接在一分钟内被拒绝超过 30 次，可能在试探。带连接和组织编号 |
| `op.failed` 且 `code` 为 `INTERNAL`，以及 `http.failed`、`web.failed` | 服务出错 |
| `job.failed` 且 `attempts` 达到 5 | 后台任务已放弃，等待人工处理 |
| `job.loop_failed`、`db.idle_error` 持续出现 | 数据库连接有问题 |
| `export.content_blocked` | 导出包里查出不该有的内容，已停止发放，要人工查原因 |
| `login.failed` 激增、`login.discovery_failed` | 登录服务故障，或有人在尝试 |
| `oauth.server_error` | 授权出错，客户端可能无法登录或更新令牌 |
| `receipt.refused` 激增 | 业务回执被拒，可能是密钥或字段不对 |

另外对 `/readyz` 设置外部探测。

## 十、费用

约数，**付款前请核对官方价格页**：[Render](https://render.com/pricing)、[Cloudflare R2](https://developers.cloudflare.com/r2/pricing/)、[Vercel](https://vercel.com/pricing)。

| 项目 | 约每月 |
|---|---|
| Render 服务（Starter） | 7 美元 |
| Render 数据库（Basic 1 GB） | 20 美元，另计存储 |
| Cloudflare R2 | 导出包很小，通常在免费额度内 |
| 模型评测 | 0。`EVAL_MAX_CALLS` 和 `EVAL_MAX_COST_MINOR` 为 0 时不会调用 |

`ORG_STORAGE_MB` 限制每个组织的存储量，单位 MB。生产环境不填时为 100，填 0 为不限。谁能创建组织、每人能建几个，见第一节。
