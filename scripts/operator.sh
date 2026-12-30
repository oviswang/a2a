#!/usr/bin/env bash
# The operator steps of docs/deploy.md in one command each, for Google Cloud Shell or any Linux terminal:
#   bash scripts/operator.sh keys   makes OAUTH_JWKS
#   bash scripts/operator.sh db     builds the tables and makes the service's DATABASE_URL
#   bash scripts/operator.sh upgrade  brings the tables up to date before a new version of the service is deployed
#   bash scripts/operator.sh stop-writes    emergency: nobody can write content any more; signing in, reading and revoking go on
#   bash scripts/operator.sh resume-writes  ends that
#   bash scripts/operator.sh status         are writes stopped, and which background work was given up
#   bash scripts/operator.sh retry-jobs     queues what was given up again
#   bash scripts/operator.sh test-alert     sends a test alert to the address you paste, before you give it to the service
#   bash scripts/operator.sh reviews  only reads: which approvals rest on reviews that no longer count, as counts and references
#   bash scripts/operator.sh rehearse-restore  copies the live database, restores the copy into a temporary one here, checks it and deletes both
#   bash scripts/operator.sh after-restore  before the service uses a restored database: ends every old way in, then you confirm who still owns each organization
#   bash scripts/operator.sh admit    only when the service says that the database in use is not cleared although it was never restored, for example after an update of PostgreSQL
#   bash scripts/operator.sh forget-reports  after a point-in-time recovery, before the service uses the new database: empties what people told the A2A.FUN team
#   bash scripts/operator.sh delete-org      deletes an organization whose owner closed it, once the time they chose is over
#   bash scripts/operator.sh delete-account  deletes the account of a person who asked for it
#   bash scripts/operator.sh claude starts Claude Code with the Companion, for the few steps that have no page yet; run it again to go on
#   bash scripts/operator.sh down   (up, left, right, enter, esc) presses that key in it, from a second window
#   bash scripts/operator.sh allow  shows in full what it wants to send, for you to decide, from a second window
# Results of keys and db go to files only this user can read, never to the screen, and are deleted at the end. They are in the home
# folder because Cloud Shell only offers downloads from there.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
VERSION=v22.24.0

node_ready() { node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=18?0:1)' 2>/dev/null; }
if ! node_ready; then
  dir="$HOME/.a2a-node"; export PATH="$dir/node-$VERSION-linux-x64/bin:$PATH"
  if ! node_ready; then
    [ "$(uname -sm)" = "Linux x86_64" ] || { echo "请先安装 Node.js 22.18 或更新的版本。"; exit 1; }
    echo "正在安装 Node.js $VERSION（只装在 $dir）……"
    mkdir -p "$dir"; file="node-$VERSION-linux-x64.tar.xz"
    (cd "$dir" && curl -fsSO "https://nodejs.org/dist/$VERSION/$file" && curl -fsS "https://nodejs.org/dist/$VERSION/SHASUMS256.txt" | grep " $file\$" | sha256sum -c --quiet && tar xf "$file" && rm "$file")
    node_ready
  fi
fi

out="" opened="" url=""
# However it ends: nothing secret stays here, and nobody is left with a database that is still open to this address.
bye() { local ended=$?; [ -z "$out" ] || rm -rf "$out"; [ -z "$opened" ] || { echo; closing "$ended"; }; }
closing() { # $1: how it ended. The reminder is always the last line.
  [ "$1" = 0 ] || [ -z "$url" ] || echo "如果上面写着 Connection terminated unexpectedly 或者“连不上数据库”，通常是这个地址还没有被允许：回到第 1 步，核对整个地址，保存后再运行同一条命令。"
  echo "最后：回到 Render，把刚才加入的 IP 从数据库的网络访问设置里删掉。"
}
trap bye EXIT
hand_over() { # $1: file, $2: the variable it is for
  echo; echo "✓ 已生成 $2，保存在 $1"
  if command -v cloudshell >/dev/null; then cloudshell download "$1" || echo "  没有弹出下载：先不要输入 ok，把这个界面截图发给帮你部署的人。"; echo "  浏览器会提示下载。打开下载的文件，全选并复制，存进密码管理器，再删掉下载的文件。"
  else echo "  另开一个窗口打开这个文件，全选并复制，存进密码管理器。"; fi
  echo "  这是机密，不要截图，也不要发给任何人。"
  # A word, not a bare Enter: pasting a command often brings an extra line break along.
  local said=""; until [ "$said" = ok ]; do read -rp "存好后输入 ok 再按回车，这里的文件会被删除：" said || break; done
}

# PostgreSQL of this major version or a newer one, server and tools, in front of whatever else there is.
postgres_at_least() {
  local newest; newest=$(ls /usr/lib/postgresql/*/bin/initdb 2>/dev/null | sort -V | tail -1 || true)
  [ -n "$newest" ] && [ "$(cut -d/ -f5 <<<"$newest")" -ge "$1" ] && export PATH="$(dirname "$newest"):$PATH"
}
# From the system's own signed packages, else from the PostgreSQL project's, whose key comes with the system's. Cloud Shell forgets it later.
install_postgres() {
  local root=(); [ "$(id -u)" = 0 ] || root=(sudo); export DEBIAN_FRONTEND=noninteractive
  echo "正在安装 PostgreSQL $1（官方软件包，约一分钟）……"
  { "${root[@]}" apt-get update; "${root[@]}" apt-get install -y postgresql-common
    # Only the programs: no server that starts by itself.
    "${root[@]}" mkdir -p /etc/postgresql-common/createcluster.d; echo "create_main_cluster = false" | "${root[@]}" tee /etc/postgresql-common/createcluster.d/a2a.conf
    apt-cache show "postgresql-$1" || "${root[@]}" /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
    "${root[@]}" apt-get install -y "postgresql-$1"; } >"$out/install.log" 2>&1 </dev/null || { tail -n 5 "$out/install.log"; return 1; }
}
# Stops the temporary server of a rehearsal and deletes it together with the copy.
clear_rehearsal() { A2A_PG_DIR="$1/pg" bash scripts/pg-local.sh stop >/dev/null 2>&1 || true; rm -rf "$1"; }

# Before anything is asked: whatever happens from here on, nothing of a rehearsal stays.
prepare_rehearsal() {
  # The copy holds everything in clear, so it is never in the home folder, which Cloud Shell keeps, and it goes however this ends.
  job=""
  trap 'ended=$?; trap "" INT TERM HUP
    [ -z "$job" ] || { kill -- "-$job" 2>/dev/null; wait "$job" 2>/dev/null; } || true
    if [ -n "$out" ]; then clear_rehearsal "$out"; if [ -e "$out" ]; then echo "✗ 没有删干净，请运行：rm -rf $out"; else echo "✓ 备份和临时数据库已删除"; fi; fi
    closing "$ended"' EXIT
  trap 'echo; echo "✗ 演练被中断"; exit 130' INT TERM HUP
  # Left by a rehearsal that was killed outright. The number of the process is part of the name: another one that has only just made its folder is running too.
  # The file with the same number is what an older copy of this script looks for and leaves.
  local left of
  for left in /tmp/a2a-rehearsal.*; do of="${left#/tmp/a2a-rehearsal.}"; [ ! -O "$left" ] || kill -0 "${of%%.*}" 2>/dev/null || kill -0 "$(cat "$left/pid" 2>/dev/null)" 2>/dev/null || clear_rehearsal "$left"; done
  echo "这个命令只读取生产数据库，不改动它。备份只放在这里的临时目录，结束后删除。"
}
# The connection string is there. Ends the script.
rehearse() {
  out=$(mktemp -d "/tmp/a2a-rehearsal.$$.XXXXXX"); echo $$ > "$out/pid"; [ "$(id -u)" != 0 ] || chmod 711 "$out"      # root starts the server as another user
  major=$(node scripts/rehearse-restore.ts version) || exit 1
  postgres_at_least "$major" || { install_postgres "$major" && postgres_at_least "$major"; } || { echo "✗ PostgreSQL 没有装好，请把这个界面截图发给帮你部署的人。"; exit 1; }
  A2A_PG_DIR="$out/pg"; A2A_PG_PASSWORD=$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')
  A2A_PG_PORT=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  export A2A_PG_DIR A2A_PG_PASSWORD A2A_PG_PORT; bash scripts/pg-local.sh start >/dev/null
  export REHEARSAL_DATABASE_URL="postgresql://postgres:$A2A_PG_PASSWORD@127.0.0.1:$A2A_PG_PORT/postgres"
  echo "正在备份、恢复和核对……"; echo
  # In a group of its own and waited for, so that an interruption is dealt with at once and nothing of it runs on.
  setsid node scripts/rehearse-restore.ts run "$out" & job=$!
  ok=0; wait "$job" || ok=$?; job=""; echo; exit "$ok"
}

# Asks for a connection string until there is one, without showing it. Sets url. With an argument, that word instead of one leaves url empty.
connection() {
  url=""; while [ -z "$url" ]; do
    read -rs line || { echo "没有收到连接串，已停下。"; exit 1; }
    [ -n "${line//[[:space:]]/}" ] || continue
    [ -z "${1:-}" ] || [ "${line//[[:space:]]/}" != "$1" ] || { url=""; return 0; }
    url=$(URL_IN="$line" node -e '
    const u = URL.parse(process.env.URL_IN.trim())
    const no = (why) => { console.error(why + " 请重新复制，粘贴后按回车："); process.exit(1) }
    if (!u || !/^postgres(ql)?:$/.test(u.protocol) || !u.password) no("这不是数据库连接串，应以 postgresql:// 开头。")
    if (!u.hostname.includes(".") && u.hostname !== "localhost") no("这是内部连接串，请改为复制 External Database URL。")
    if (!u.searchParams.has("sslmode")) u.searchParams.set("sslmode", "require")
    console.log(u.href)') || url=""
  done
}

case "${1:-}" in
  keys)
    out=$(mktemp -d -p "$HOME" a2a-key.XXXXXX); node scripts/make-jwks.ts > "$out/OAUTH_JWKS.txt"
    hand_over "$out/OAUTH_JWKS.txt" OAUTH_JWKS ;;
  test-alert)
    echo "粘贴接收告警的地址后按回车（屏幕上不会显示）："
    line=""; while [ -z "${line//[[:space:]]/}" ]; do read -rs line || { echo "没有收到地址，已停下。"; exit 1; }; done
    ALERT_WEBHOOK_URL="$line" NODE_NO_WARNINGS=1 node scripts/test-alert.ts ;;
  db|upgrade|rehearse-restore|stop-writes|resume-writes|status|retry-jobs|reviews|forget-reports|after-restore|keep-record|admit|delete-org|delete-account)
    [ "$1" != rehearse-restore ] || prepare_rehearsal
    # Already installed for this version: an emergency should not wait for it.
    # A linked node_modules belongs to another checkout, and npm ci would empty that one.
    [ -L node_modules ] || [ node_modules/.package-lock.json -nt package-lock.json ] || { echo "正在安装依赖……"; npm ci --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null; }
    ip=$(curl -4fs -m 10 https://api.ipify.org || true); ip="${ip:+$ip/32}"
    opened=1; echo; echo "1. 在 Render 打开数据库 a2a-db，在网络访问设置里加入这个地址：${ip:-没有查到，请先停下}"
    [ "$1" != after-restore ] || echo "   注意：这次是恢复出来的新库，不是正在使用的那个 a2a-db。下一步的连接串也从新库复制。"
    [ -z "$ip" ] || echo "   请从头到尾核对整个地址，四段数字都要和这里一样。只对开头或结尾不够。"
    echo "2. 复制 External Database URL，粘贴到这里后按回车（屏幕上不会显示）："
    # Ask again after an empty or wrong line: pasting the command often brings an extra line break along.
    connection; echo "已收到连接串。"
    export MIGRATE_DATABASE_URL="$url" NODE_NO_WARNINGS=1
    [ "$1" != rehearse-restore ] || rehearse
    case "$1" in stop-writes|resume-writes|status|retry-jobs|reviews|forget-reports)
      if [ "$1" = reviews ]; then ask=(scripts/unsupported-approvals.ts); elif [ "$1" = forget-reports ]; then ask=(scripts/backup.ts forget-reports); else ask=(scripts/service-control.ts "$1"); fi
      echo; done=0; node "${ask[@]}" || done=1
      exit "$done" ;;
    esac
    # Asks by itself, one owner after the other.
    if [ "$1" = after-restore ]; then
      echo; echo "3. 出问题之前一直在用的旧库，如果还能打开，在它的网络访问设置里也加入上面的地址，再粘贴它的 External Database URL。"
      echo "   只会读取它，用来找出备份之后移除、撤回和删除了什么。旧库已经没有了，就输入 none。然后按回车（屏幕上不会显示）："
      new="$url"; connection none; [ "$url" != "$new" ] || { echo "✗ 两次粘贴的是同一个库，什么都没有改动。"; exit 1; }
      export OLD_DATABASE_URL="$url"; [ -z "$url" ] && echo "没有旧库。" || echo "已收到旧库的连接串。"
      if [ -z "$url" ]; then
        echo "   以前用 keep-record 存过撤销清单，就输入那个文件的完整位置。没有就直接按回车："; read -r OLD_RECORD || OLD_RECORD=""
        [ -z "$OLD_RECORD" ] || [ -f "$OLD_RECORD" ] || { echo "✗ 没有找到这个文件，什么都没有改动。"; exit 1; }
        export OLD_RECORD
      fi
      echo; done=0; node scripts/after-restore.ts || done=1
      [ -z "$OLD_DATABASE_URL" ] || echo "旧库里加入的地址也要删掉。"
      exit "$done"
    fi
    if [ "$1" = keep-record ]; then
      out=$(mktemp -d -p "$HOME" a2a-record.XXXXXX); echo; node scripts/keep-record.ts "$out/a2a-taken-back.json" || { rm -rf "$out"; exit 1; }
      echo "文件：$out/a2a-taken-back.json"; ! command -v cloudshell >/dev/null || cloudshell download "$out/a2a-taken-back.json" || true
      echo "把它存在只有你能打开的地方，和数据库、备份分开放。最多保留 30 天。"
      said=""; until [ "$said" = ok ]; do read -rp "存好后输入 ok 再按回车，这里的文件会被删除：" said || break; done; rm -rf "$out"; exit 0
    fi
    if [ "$1" = admit ]; then echo; done=0; node scripts/admission.ts || done=1; exit "$done"; fi
    # First shows what would go, then asks. What to delete is typed in and not an argument: an address does not belong in the history of a terminal.
    case "$1" in delete-org|delete-account)
      if [ "$1" = delete-org ]; then what=org; echo "3. 输入要删除的组织的编号（运行 status 可以看到）："; else what=account; echo "3. 输入要删除的账号的邮箱或编号："; fi
      ERASE_WHO=""; while [ -z "${ERASE_WHO//[[:space:]]/}" ]; do read -r ERASE_WHO || { echo "没有收到，什么都没有删除。"; exit 1; }; done; export ERASE_WHO
      echo; node scripts/erase.ts show "$what" || exit 1
      said=""; read -rp "删除后不能恢复。确定要删除，就输入 delete 再按回车：" said || true
      [ "$said" = delete ] || { echo; echo "什么都没有删除。"; exit 1; }
      echo; done=0; node scripts/erase.ts delete "$what" || done=1
      exit "$done" ;;
    esac
    # An older copy of this repository would find nothing to do, so it is compared with what is published in main.
    mine=$(cd db/migrations && ls *.up.sql | sed 's/\.up\.sql$//'); newest=$(tail -n 1 <<<"$mine")
    main=$(GIT_TERMINAL_PROMPT=0 timeout 60 git fetch -q origin main 2>/dev/null && git ls-tree --name-only FETCH_HEAD db/migrations/ | sed -n 's|^db/migrations/\(.*\)\.up\.sql$|\1|p' | sort) || main=""
    unfinished() { echo; echo "✗ 数据库结构没有更新完。已经完成的部分会保留，正在运行的服务不受影响，内容没有变化。"
      echo "过几分钟再运行同一条命令，它从停下的地方继续。还是不行，就把这个界面截图发给帮你部署的人。"; exit 1; }
    outdated() { echo; echo "✗ 什么都没有更新：这份代码是旧的。请运行 git pull --ff-only，再运行同一条命令。还是这样，就把这个界面截图发给帮你部署的人。"; exit 1; }
    echo; echo "这份代码：$(git log -1 --format='%h，%cs' 2>/dev/null || echo 版本未知)。最后一项迁移：$newest"
    echo "GitHub 上的 main：$([ -n "$main" ] && tail -n 1 <<<"$main" || echo "没有查到")"
    # Only looking changes nothing, so whatever fails here has nothing to do with somebody holding a table, and waiting is the wrong advice.
    state=$(node scripts/migrate.ts status 2>&1) || { echo "$state"; case "$state" in
      *'does not know'*) outdated ;;
      *'changed after it was applied'*) echo; echo "✗ 什么都没有更新：数据库里已经执行过的一项迁移，和这份代码里的不一样。等一等不会有帮助。请把这个界面截图发给帮你部署的人。"; exit 1 ;;
      *) echo; echo "✗ 没有读到数据库，所以什么都没有更新。等一等不会有帮助。请核对两样："
        echo "一、上面第 1 步的 IP 已经加入数据库 a2a-db，并且已经保存。二、粘贴的是这个数据库现在的 External Database URL，完整，没有改动。"
        echo "改好后再运行同一条命令。还是不行，就把这个界面截图发给帮你部署的人。"; exit 1 ;; esac; }
    had=$(sed -n 's/^applied //p' <<<"$state" | tail -n 1); echo "数据库现在：${had:-还没有结构}"
    if [ "$1" = upgrade ] && [ -z "$had" ]; then
      echo; echo "✗ 什么都没有更新：这个数据库是空的，或者不是 A2A.FUN 的数据库。多半是粘贴了另一个数据库的连接串，请在 Render 打开 a2a-db 重新复制。"
      echo "真的要建一个新的库，请运行 bash scripts/operator.sh db。"; exit 1
    fi
    [ -z "$main" ] || [ -z "$(grep -vxF "$mine" <<<"$main")" ] || outdated
    if grep -q '^pending ' <<<"$state"; then
      echo "正在更新数据库结构……有人正在用的表会等一等再试，可能要几分钟。"
      node scripts/migrate.ts up || unfinished
      if node scripts/migrate.ts status | grep -v '^applied '; then echo "还有未完成的迁移，请停下。"; exit 1; fi
      done="已从 ${had:-空库} 更新到 $newest"
    elif [ -z "$main" ] && [ "$1" = upgrade ]; then
      echo; echo "✗ 没有要更新的，也没有查到 GitHub 上的 main，所以不能确定这份代码是不是最新的。请核对上面的编号是不是要发布的版本，或者稍后再运行。"; exit 1
    else done="已经是 $newest，这次没有要更新的"; fi
    # An upgrade keeps the service's login: making a new one would lock out the running service.
    if [ "$1" = upgrade ]; then
      echo; echo "✓ 数据库结构$done，服务不用改连接串。下一步见 docs/deploy.md 第五节。"
      if [ -z "$main" ]; then echo "没有查到 GitHub 上的 main。请自己核对这个编号就是要发布的版本。"
      elif ! grep -qxF "$newest" <<<"$main"; then echo "注意：GitHub 上的 main 还没有 $newest，要发布的版本还没有合并。先合并，再部署服务。"; fi
      exit 0
    fi
    out=$(mktemp -d -p "$HOME" a2a-key.XXXXXX)
    # The service reaches the database over Render's private network: the first label of the external host, without TLS parameters.
    node scripts/service-login.ts | node -e '
      const u = new URL(require("node:fs").readFileSync(0, "utf8").trim()); u.hostname = u.hostname.split(".")[0]; u.search = ""; console.log(u.href)' > "$out/DATABASE_URL.txt"
    hand_over "$out/DATABASE_URL.txt" DATABASE_URL ;;
  up|down|left|right|enter|esc)
    # For a phone keyboard without these keys: typed in a second window, pressed in the one Claude Code runs in.
    case "$1" in up) key=Up;; down) key=Down;; left) key=Left;; right) key=Right;; enter) key=Enter;; esc) key=Escape;; esac
    tmux -L a2a send-keys -t claude "$key" 2>/dev/null || { echo "Claude Code 没有在运行。请先运行：bash scripts/operator.sh claude"; exit 1; }
    # Show where that led, so that nobody has to guess whether a key counted, or press it twice.
    sleep 0.6; echo "已按下 $1。Claude Code 现在的画面："; echo
    tmux -L a2a capture-pane -p -t claude 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 16 || echo "（Claude Code 已退出）" ;;
  allow)
    # What Claude Code wants to send, in full, for the person to decide here.
    exec node "$HOME/.a2a-companion/a2a-companion/companion/bin/a2a-companion.mjs" allow --client claude_code --home "$HOME/.claude/plugins/data/a2a-companion-a2a-fun" ;;
  claude)
    unset TMUX                                                     # Cloud Shell may already be inside one of its own
    # Still running, for example after the browser was closed: go back to it.
    if tmux -L a2a has-session -t claude 2>/dev/null; then exec tmux -L a2a attach -d -t claude; fi
    # Exactly the version with evidence: any other gets no session with an organization, so no export and no invitation.
    version=2.1.358; tool="$HOME/.a2a-claude"; plugin="$HOME/.a2a-companion"; work="$HOME/a2a-work"; url="${A2A_SERVICE_URL:-https://api.a2a.fun/mcp}"
    export PATH="$tool/node_modules/.bin:$PATH" DISABLE_AUTOUPDATER=1
    if [ "$("$tool/node_modules/.bin/claude" --version 2>/dev/null | cut -d' ' -f1)" != "$version" ]; then
      echo "正在安装 Claude Code $version（只装在 $tool，约一两分钟）……"
      mkdir -p "$tool"; npm install --prefix "$tool" --no-audit --no-fund --no-update-notifier --loglevel=error "@anthropic-ai/claude-code@$version" >/dev/null
      # npm 12 leaves out install scripts, and this one puts the program in place. Running it again does no harm.
      node "$tool/node_modules/@anthropic-ai/claude-code/install.cjs"
      [ "$(claude --version | cut -d' ' -f1)" = "$version" ] || { echo "Claude Code 没有装好，请把这个界面截图发给帮你部署的人。"; exit 1; }
    fi
    if ! claude auth status 2>/dev/null | grep -Eq '"loggedIn": *true'; then
      echo; echo "第一次登录：你的 Claude 账号。打开下面的链接，同意后把网页给出的代码粘贴回来。"; claude auth login
    fi
    node packages/companion-core/package.mjs "$plugin" >/dev/null
    claude plugin list 2>/dev/null | grep -q a2a-companion@a2a-fun || { claude plugin marketplace add "$plugin" >/dev/null; claude plugin install a2a-companion@a2a-fun --config "service_url=$url" >/dev/null; }
    echo; echo "第二次登录：A2A.FUN。"
    A2A_COMPANION_HOME="$HOME/.claude/plugins/data/a2a-companion-a2a-fun" A2A_SERVICE_URL="$url" LC_ALL=zh_CN.UTF-8 node "$plugin/a2a-companion/companion/bin/a2a-companion.mjs" login "$tool/node_modules/.bin/claude" --client claude_code
    mkdir -p "$work"; cd "$work"
    # In tmux, so that a second window can press keys here and a closed browser does not end the session.
    command -v tmux >/dev/null || exec claude
    exec tmux -L a2a new-session -s claude claude \; set -g status off \; set -g escape-time 20 ;;
  *) echo "用法：bash scripts/operator.sh keys、db、upgrade、stop-writes、resume-writes、status、retry-jobs、reviews、after-restore、keep-record、admit、forget-reports、delete-org、delete-account、rehearse-restore、test-alert、claude、allow，或 up、down、left、right、enter、esc"; exit 2 ;;
esac
