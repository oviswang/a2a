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
#   bash scripts/operator.sh claude starts Claude Code with the Companion, for exports and invitations; run it again to go on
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

out="" opened=""
# However it ends: nothing secret stays here, and nobody is left with a database that is still open to this address.
bye() { [ -z "$out" ] || rm -rf "$out"; [ -z "$opened" ] || { echo; echo "最后：回到 Render，把刚才加入的 IP 从数据库的网络访问设置里删掉。"; }; }
trap bye EXIT
hand_over() { # $1: file, $2: the variable it is for
  echo; echo "✓ 已生成 $2，保存在 $1"
  if command -v cloudshell >/dev/null; then cloudshell download "$1" || echo "  没有弹出下载：先不要输入 ok，把这个界面截图发给帮你部署的人。"; echo "  浏览器会提示下载。打开下载的文件，全选并复制，存进密码管理器，再删掉下载的文件。"
  else echo "  另开一个窗口打开这个文件，全选并复制，存进密码管理器。"; fi
  echo "  这是机密，不要截图，也不要发给任何人。"
  # A word, not a bare Enter: pasting a command often brings an extra line break along.
  local said=""; until [ "$said" = ok ]; do read -rp "存好后输入 ok 再按回车，这里的文件会被删除：" said || break; done
}

case "${1:-}" in
  keys)
    out=$(mktemp -d -p "$HOME" a2a-key.XXXXXX); node scripts/make-jwks.ts > "$out/OAUTH_JWKS.txt"
    hand_over "$out/OAUTH_JWKS.txt" OAUTH_JWKS ;;
  test-alert)
    echo "粘贴接收告警的地址后按回车（屏幕上不会显示）："
    line=""; while [ -z "${line//[[:space:]]/}" ]; do read -rs line || { echo "没有收到地址，已停下。"; exit 1; }; done
    ALERT_WEBHOOK_URL="$line" NODE_NO_WARNINGS=1 node scripts/test-alert.ts ;;
  db|upgrade|stop-writes|resume-writes|status|retry-jobs|reviews)
    # Already installed for this version: an emergency should not wait for it.
    # A linked node_modules belongs to another checkout, and npm ci would empty that one.
    [ -L node_modules ] || [ node_modules/.package-lock.json -nt package-lock.json ] || { echo "正在安装依赖……"; npm ci --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null; }
    ip=$(curl -4fs -m 10 https://api.ipify.org || true); ip="${ip:+$ip/32}"
    opened=1; echo; echo "1. 在 Render 打开数据库 a2a-db，在网络访问设置里加入这个地址：${ip:-没有查到，请先停下}"
    echo "2. 复制 External Database URL，粘贴到这里后按回车（屏幕上不会显示）："
    # Ask again after an empty or wrong line: pasting the command often brings an extra line break along.
    url=""; while [ -z "$url" ]; do
      read -rs line || { echo "没有收到连接串，已停下。"; exit 1; }
      [ -n "${line//[[:space:]]/}" ] || continue
      url=$(URL_IN="$line" node -e '
      const u = URL.parse(process.env.URL_IN.trim())
      const no = (why) => { console.error(why + " 请重新复制，粘贴后按回车："); process.exit(1) }
      if (!u || !/^postgres(ql)?:$/.test(u.protocol) || !u.password) no("这不是数据库连接串，应以 postgresql:// 开头。")
      if (!u.hostname.includes(".") && u.hostname !== "localhost") no("这是内部连接串，请改为复制 External Database URL。")
      if (!u.searchParams.has("sslmode")) u.searchParams.set("sslmode", "require")
      console.log(u.href)') || url=""
    done; echo "已收到连接串。"
    export MIGRATE_DATABASE_URL="$url" NODE_NO_WARNINGS=1
    case "$1" in stop-writes|resume-writes|status|retry-jobs|reviews)
      if [ "$1" = reviews ]; then ask=(scripts/unsupported-approvals.ts); else ask=(scripts/service-control.ts "$1"); fi
      echo; done=0; node "${ask[@]}" || done=1
      exit "$done" ;;
    esac
    # An older copy of this repository would find nothing to do and look like a success.
    newest=$(basename "$(ls db/migrations/*.up.sql | tail -n 1)" .up.sql); echo "这份代码：$(git log -1 --format='%h，%cs' 2>/dev/null || echo 版本未知)。最后一项迁移：$newest"
    echo "正在更新数据库结构……"; node scripts/migrate.ts up
    if node scripts/migrate.ts status | grep -v '^applied '; then echo "还有未完成的迁移，请停下。"; exit 1; fi
    # An upgrade keeps the service's login: making a new one would lock out the running service.
    if [ "$1" = upgrade ]; then echo; echo "✓ 数据库结构已到 $newest，服务不用改连接串。请核对这个编号不低于要发布的版本，见 docs/deploy.md 第八节。"; exit 0; fi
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
    A2A_COMPANION_HOME="$HOME/.claude/plugins/data/a2a-companion-a2a-fun" A2A_SERVICE_URL="$url" node "$plugin/a2a-companion/companion/bin/a2a-companion.mjs" login "$tool/node_modules/.bin/claude" --client claude_code
    mkdir -p "$work"; cd "$work"
    # In tmux, so that a second window can press keys here and a closed browser does not end the session.
    command -v tmux >/dev/null || exec claude
    exec tmux -L a2a new-session -s claude claude \; set -g status off \; set -g escape-time 20 ;;
  *) echo "用法：bash scripts/operator.sh keys、db、upgrade、stop-writes、resume-writes、status、retry-jobs、reviews、test-alert、claude、allow，或 up、down、left、right、enter、esc"; exit 2 ;;
esac
