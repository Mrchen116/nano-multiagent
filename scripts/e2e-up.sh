#!/usr/bin/env bash
# scripts/e2e-up.sh — start the full IM + Gateway stack inside the
# current worktree, with ephemeral ports and an isolated Gateway config.
#
# Idempotent within one worktree: if any .pid file is live, refuses to start to
# avoid clobbering. Run scripts/e2e-down.sh first if you want a clean restart.
#
# refactor-381: replaces the ~12-step manual setup ritual that worker /
# reviewer / contributor each had to re-invent (see
# docs/changes/archive/bugfix-380-llm-upstream-error-visible/retro.md §2).
#
# Usage:
#   ./scripts/e2e-up.sh                                  # repository default profile
#   ./scripts/e2e-up.sh --profile daily                 # Personal Agent, 家庭健康助手, 禅, Nano Growth
#   ./scripts/e2e-up.sh --vite                           # optional frontend HMR
#   ./scripts/e2e-up.sh --feishu                         # dedicated test Bot profile
#   ./scripts/e2e-up.sh --main-config /path/to/cfg.yaml  # alt source config
#   ./scripts/e2e-up.sh --wt /custom/worktree/path       # alt target worktree
#
#   ./scripts/e2e-up.sh --wt /empty/runtime --preview-url https://preview-a.example.com
#   ./scripts/e2e-up.sh --wt /existing/runtime --preview-url https://preview-a.example.com --resume
#
# Side effects in $WT_ROOT (default = $PWD):
#   .e2e-ports.env            (source this in your shell to expose ports)
#   .e2e-jwt-secret           (random IM JWT secret for this run)
#   .gateway-config.yaml      (isolated copy of main config)
#   .gateway-workspace/       (per-agent workspaces isolated from the user home)
#   .im.pid / .gateway.pid / optional .vite.pid (+ process-start guards)
#   .im.log / gateway.log / optional .vite.log

set -euo pipefail

# Resolve the repository from this script, not the caller's worktree: pytest can
# pass an arbitrary temporary directory as --wt.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd 2>/dev/null)"
DEFAULT_E2E_CONFIG="$REPO_ROOT/config/e2e/gateway.yaml"
DEFAULT_FEISHU_ENV="${XDG_CONFIG_HOME:-$HOME/.config}/nano-multiagent/feishu-e2e.env"
DEFAULT_FEISHU_LOCK_ROOT="${XDG_RUNTIME_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/nano-multiagent}"

# ─── arg parsing ─────────────────────────────────────────────────────────────

WT_ROOT="${PWD}"
MAIN_CFG="$DEFAULT_E2E_CONFIG"
E2E_PROFILE="default"
START_VITE=0
PROFILE_FLAGS=0
PREVIEW_URL=""
RESUME=0
ADMIN_PASSWORD=nano1234
PUBLIC_MODE=0
FEISHU_ENV="$DEFAULT_FEISHU_ENV"
MAIN_CONFIG_EXPLICIT=0
FEISHU_LOCK_DIR=""
FEISHU_LOCK_HELD=0
# One script-owned, condition-polled cold-start budget. Tests may lower it to
# exercise the deadline without changing production-facing Gateway timeouts.
IM_READINESS_TIMEOUT_SECONDS="${NANO_MULTIAGENT_E2E_IM_READINESS_TIMEOUT_SECONDS:-30}"
IM_READINESS_POLL_SECONDS=0.2

if ! [[ "$IM_READINESS_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "NANO_MULTIAGENT_E2E_IM_READINESS_TIMEOUT_SECONDS must be a positive integer" >&2
  exit 2
fi

release_feishu_listener_lock() {
  [[ $FEISHU_LOCK_HELD -eq 1 ]] || return 0
  local owner_file="$FEISHU_LOCK_DIR/owner"
  if [[ -f "$owner_file" ]] && grep -Fqx "worktree=$WT_ROOT" "$owner_file"; then
    rm -f "$owner_file"
    rmdir "$FEISHU_LOCK_DIR" 2>/dev/null || true
  fi
  FEISHU_LOCK_HELD=0
}

claim_feishu_listener_lock() {
  FEISHU_LOCK_DIR="$(
    WT_CFG_PY="$WT_CFG" FEISHU_LOCK_ROOT="$DEFAULT_FEISHU_LOCK_ROOT" python3 - <<'PY'
import hashlib
import os
from pathlib import Path

import yaml

with open(os.environ["WT_CFG_PY"], encoding="utf-8") as stream:
    config = yaml.safe_load(stream)
for channel in config.get("channels", []):
    if channel.get("name") == "feishu:e2e":
        bot_open_id = channel["settings"]["botOpenId"]
        digest = hashlib.sha256(bot_open_id.encode("utf-8")).hexdigest()[:16]
        print(Path(os.environ["FEISHU_LOCK_ROOT"]) / f"feishu-e2e-{digest}.lock")
        break
else:
    raise RuntimeError("Feishu E2E channel was not rendered")
PY
  )"
  mkdir -p "$(dirname "$FEISHU_LOCK_DIR")"
  if ! mkdir "$FEISHU_LOCK_DIR" 2>/dev/null; then
    local owner_file="$FEISHU_LOCK_DIR/owner"
    local owner_pid=""
    local owner_worktree=""
    if [[ -f "$owner_file" ]]; then
      owner_pid="$(sed -n 's/^pid=//p' "$owner_file" | head -1)"
      owner_worktree="$(sed -n 's/^worktree=//p' "$owner_file" | head -1)"
    fi
    if [[ "$owner_pid" =~ ^[0-9]+$ ]] && kill -0 "$owner_pid" 2>/dev/null; then
      echo "dedicated Feishu E2E listener is already owned by ${owner_worktree:-another worktree}" >&2
      echo "stop that stack with scripts/e2e-down.sh before starting another --feishu stack" >&2
      return 1
    fi
    rm -f "$owner_file"
    if ! rmdir "$FEISHU_LOCK_DIR" 2>/dev/null || ! mkdir "$FEISHU_LOCK_DIR"; then
      echo "could not clear stale Feishu E2E listener lock: $FEISHU_LOCK_DIR" >&2
      return 1
    fi
  fi
  printf 'worktree=%s\npid=%s\n' "$WT_ROOT" "$$" > "$FEISHU_LOCK_DIR/owner"
  FEISHU_LOCK_HELD=1
  trap release_feishu_listener_lock EXIT
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --wt) WT_ROOT="$(cd "$2" && pwd)"; shift 2 ;;
    --main-config) MAIN_CFG="$2"; MAIN_CONFIG_EXPLICIT=1; shift 2 ;;
    --profile) E2E_PROFILE="$2"; PROFILE_FLAGS=$((PROFILE_FLAGS + 1)); shift 2 ;;
    --feishu) E2E_PROFILE="feishu"; PROFILE_FLAGS=$((PROFILE_FLAGS + 1)); shift ;;
    --preview-url)
      [[ "${2:-}" =~ ^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "expected a public HTTPS origin" >&2; exit 2; }
      PREVIEW_URL="$2"; shift 2 ;;
    --resume) RESUME=1; shift ;;
    --vite) START_VITE=1; shift ;;
    --feishu-env) FEISHU_ENV="$2"; shift 2 ;;
    -h|--help) sed -n '1,/^set -e/p' "$0" | sed -n '2,/^$/p'; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if (( PROFILE_FLAGS > 1 )); then
  echo "select exactly one E2E profile" >&2
  exit 2
fi

case "$E2E_PROFILE" in
  default)
    ;;
  daily|feishu)
    if [[ $MAIN_CONFIG_EXPLICIT -eq 1 ]]; then
      echo "$E2E_PROFILE profile cannot be combined with --main-config" >&2
      exit 2
    fi
    ;;
  *)
    echo "unknown E2E profile: $E2E_PROFILE (expected default, daily or feishu)" >&2
    exit 2
    ;;
esac

python3 "$SCRIPT_DIR/dev_host.py" guard --repo "$REPO_ROOT" --runtime "$WT_ROOT" --profile "$E2E_PROFILE"
if [[ -n "$PREVIEW_URL" ]]; then
  if [[ $MAIN_CONFIG_EXPLICIT -eq 1 || "$E2E_PROFILE" == "feishu" || $START_VITE -eq 1 ]]; then
    echo "public previews require the built UI and repository default or daily profile" >&2
    exit 2
  fi
  umask 077
  PUBLIC_MODE=1
elif [[ $RESUME -eq 1 || -e "$WT_ROOT/.e2e-preview-password" ]]; then
  echo "resuming a public preview requires --preview-url and --resume" >&2
  exit 2
elif [[ $MAIN_CONFIG_EXPLICIT -eq 0 ]]; then
  MAIN_CFG="$(python3 "$SCRIPT_DIR/dev_host.py" e2e-config --repo "$REPO_ROOT")"
fi

if [[ ! -f "$MAIN_CFG" ]]; then
  echo "E2E config not found: $MAIN_CFG" >&2
  echo "restore the repository E2E config or pass --main-config" >&2
  exit 1
fi

# ─── liveness check (refuse to clobber) ──────────────────────────────────────

for pidfile in "$WT_ROOT/.im.pid" "$WT_ROOT/.gateway.pid" "$WT_ROOT/.vite.pid"; do
  if [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    echo "service still running: $pidfile (pid=$(cat "$pidfile"))" >&2
    echo "run ./scripts/e2e-down.sh first" >&2
    exit 1
  fi
done

WT_CFG="$WT_ROOT/.gateway-config.yaml"
PORT_MAP="$WT_ROOT/.e2e-ports.env"
if [[ $RESUME -eq 1 ]]; then
  for required in .e2e-ports.env .gateway-config.yaml .e2e-jwt-secret .e2e-preview-password channel-credentials-v1.pem data/im_service.sqlite3; do
    [[ -s "$WT_ROOT/$required" ]] || { echo "missing preview state: $required" >&2; exit 1; }
  done
  read_port_map() { sed -n "s/^export $1=//p" "$PORT_MAP"; }
  IM_PORT="$(read_port_map IM_PORT)"
  NODE_ID="$(read_port_map NODE_ID)"
  SAVED_PROFILE="$(read_port_map E2E_PROFILE)"
  if [[ "$(read_port_map UI_URL)" != "$PREVIEW_URL" || ! "$IM_PORT" =~ ^[1-9][0-9]*$ || -z "$NODE_ID" ||
        ! "$SAVED_PROFILE" =~ ^(default|daily)$ || ( $PROFILE_FLAGS -gt 0 && "$E2E_PROFILE" != "$SAVED_PROFILE" ) ]]; then
    echo "preview URL, profile or saved port map does not match" >&2
    exit 1
  fi
  E2E_PROFILE="$SAVED_PROFILE"
  JWT_SECRET="$(cat "$WT_ROOT/.e2e-jwt-secret")"
  ADMIN_PASSWORD="$(cat "$WT_ROOT/.e2e-preview-password")"
elif [[ -n "$PREVIEW_URL" ]]; then
  if [[ -n "$(ls -A "$WT_ROOT")" ]]; then
    echo "new preview requires an empty runtime directory; use --resume for an existing preview" >&2
    exit 1
  fi
  ADMIN_PASSWORD="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
  printf '%s\n' "$ADMIN_PASSWORD" > "$WT_ROOT/.e2e-preview-password"
else
  # A failed fresh start must not expose a previous run's successful handoff.
  rm -f "$WT_ROOT/.e2e-daily.json" "$PORT_MAP"
fi

# ─── port allocation ─────────────────────────────────────────────────────────

# REPO_ROOT was resolved from this script before arguments were parsed. It must
# not follow $WT_ROOT because test fixtures commonly use a non-git temp path.
FREE_PORTS_SH="$REPO_ROOT/scripts/free-ports.sh"
[[ -x "$FREE_PORTS_SH" ]] || FREE_PORTS_SH="$SCRIPT_DIR/free-ports.sh"
# IM and optional Vite listen on isolated ports; DSH is a managed stdio child.
VITE_PORT=""
if [[ $START_VITE -eq 1 ]]; then
  read -r IM_PORT VITE_PORT < <("$FREE_PORTS_SH" 2)
elif [[ $RESUME -eq 0 ]]; then
  read -r IM_PORT < <("$FREE_PORTS_SH" 1)
fi
IM_URL="http://127.0.0.1:$IM_PORT"
UI_URL="$IM_URL"
# Never inherit a different environment's browser-origin allowance.
export IM_BROWSER_ORIGINS="$PREVIEW_URL"
if [[ -n "$PREVIEW_URL" ]]; then UI_URL="$PREVIEW_URL"; fi
if [[ $START_VITE -eq 1 ]]; then
  UI_URL="http://127.0.0.1:$VITE_PORT"
  export IM_BROWSER_ORIGINS="$UI_URL"
fi

prepare_fresh_stack() {
  JWT_SECRET="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
  echo "$JWT_SECRET" > "$WT_ROOT/.e2e-jwt-secret"

  cp "$MAIN_CFG" "$WT_CFG"
  if [[ "$E2E_PROFILE" == "feishu" ]]; then
    python3 "$SCRIPT_DIR/e2e_feishu_config.py" \
      --config "$WT_CFG" \
      --env "$FEISHU_ENV"
    claim_feishu_listener_lock
  fi
  chmod 600 "$WT_CFG"

  WT_NAME="$(basename "$WT_ROOT")"
  NODE_ID="wt-${WT_NAME}-$$"
  WORKSPACE_DIR="$WT_ROOT/.gateway-workspace"

  ADMIN_PASSWORD="$ADMIN_PASSWORD" WT_CFG_PY="$WT_CFG" NODE_ID="$NODE_ID" IM_PORT="$IM_PORT" WORKSPACE_DIR="$WORKSPACE_DIR" WT_ROOT_PY="$WT_ROOT" WECHAT_E2E_URL="${NANO_WECHAT_E2E_BASE_URL:-}" \
    python3 - <<'PYCFG'
import os, yaml
path = os.environ["WT_CFG_PY"]
with open(path) as f: cfg = yaml.safe_load(f)
cfg.setdefault("node", {})["node_id"] = os.environ["NODE_ID"]
cfg["node"]["user_id"] = ""
cfg.setdefault("im_service", {}).update(url=f"http://127.0.0.1:{os.environ['IM_PORT']}", token="", username="nano", password=os.environ["ADMIN_PASSWORD"])
cfg["im_service"].pop("refresh_token", None)
wsd = os.environ["WORKSPACE_DIR"]
cfg["node"]["workspace_base"] = wsd
cfg.setdefault("gateway", {})["autostart"] = False
env_cfg = cfg["gateway"].setdefault("environment", {})
env_cfg["NANO_OWNER_CONFIG_ROOT"] = os.path.join(os.environ["WT_ROOT_PY"], ".gateway-owner")
if os.environ.get("WECHAT_E2E_URL"):
    env_cfg["NANO_WECHAT_E2E_BASE_URL"] = os.environ["WECHAT_E2E_URL"]
else:
    env_cfg.pop("NANO_WECHAT_E2E_BASE_URL", None)
for agent in cfg.get("agents", []):
    agent["workspace_root"] = os.path.join(wsd, agent["agent_id"])
    if agent.get("skills_selection_mode") != "explicit_denylist":
        agent["skills_selection_mode"] = "explicit_denylist"
        agent["skills"] = []
with open(path, "w") as f: yaml.safe_dump(cfg, f, allow_unicode=True, sort_keys=False)
PYCFG

  # An explicit critical-path model override must be registered in the copied config.
  # The selector changes only the worktree-local default, so preset and dynamically
  # created agents use the same route.
  if [[ "$E2E_PROFILE" == "daily" ]]; then
    PYTHONPATH="$REPO_ROOT" python3 "$SCRIPT_DIR/e2e_daily.py" "$WT_CFG"
  elif [[ -n "${NANO_MULTIAGENT_E2E_MODEL:-}" ]]; then
    python3 "$SCRIPT_DIR/e2e_catalog.py" "$WT_CFG"
  fi

  # Prepare isolated workspaces and consume fixture-only initial roles before Node reads its config.
  python3 - "$WT_CFG" "$WORKSPACE_DIR" <<'PY'
import os, sys, yaml
cfg_path, wsd = sys.argv[1], sys.argv[2]
with open(cfg_path) as f: cfg = yaml.safe_load(f)
os.makedirs(wsd, exist_ok=True)
owner_root = cfg.get("gateway", {}).get("environment", {}).get("NANO_OWNER_CONFIG_ROOT") or os.path.join(os.path.dirname(wsd), ".gateway-owner")
for agent in cfg.get("agents", []):
    os.makedirs(agent["workspace_root"], exist_ok=True)
    initial_role = agent.pop("initial_role", None)
    if initial_role is not None:
        directory = os.path.join(owner_root, "agents", agent["agent_id"])
        os.makedirs(directory, exist_ok=True)
        with open(os.path.join(directory, "ROLE.md"), "w", encoding="utf-8") as role:
            role.write(initial_role)
with open(cfg_path, "w", encoding="utf-8") as output:
    yaml.safe_dump(cfg, output, allow_unicode=True, sort_keys=False)
PY

  # feat-393 fix-r1: remove stale IM DB before each e2e run so heartbeat conversations
  # created by a previous run (with different owner_id) do not pollute the new instance.
  # The DB path is cwd-relative (data/im_service.sqlite3) so we remove it from $WT_ROOT.
  rm -f "$WT_ROOT/data/im_service.sqlite3" "$WT_ROOT/data/im_service.sqlite3-wal" "$WT_ROOT/data/im_service.sqlite3-shm"
  # Each run gets a fresh node identity; preserve prior per-node DSH evidence.
  rm -f "$WT_ROOT/channel-credentials-v1.pem" "$WT_ROOT/device-binding-operation.json"
}
if [[ $RESUME -eq 0 ]]; then prepare_fresh_stack; fi

if [[ ! -f "$REPO_ROOT/apps/im-server/lib/main.js" || ! -f "$REPO_ROOT/apps/node/lib/cli.js" ]]; then
  echo "Build first: pnpm install --frozen-lockfile && pnpm build" >&2
  exit 1
fi

# Verify both UI builds against their sources, dependencies and output contents.
# Keep the same-origin base for both built assets and optional Vite.
export VITE_IM_API_BASE_URL=""
python3 "$SCRIPT_DIR/e2e_ui.py"
export IM_FRONTEND_DIST_DIR="$REPO_ROOT/src/IM/frontend/dist"
export IM_TRAJECTORY_DIST_DIR="$REPO_ROOT/packages/dsh-trajectory-viewer/dist"
cd "$WT_ROOT"
IM_PUBLIC_URL="${PREVIEW_URL:-$IM_URL}" IM_JWT_SECRET="$JWT_SECRET" IM_DB_PATH="$WT_ROOT/data/im_service.sqlite3" IM_UPLOAD_DIR="$WT_ROOT/data/uploads" IM_PUBLIC_MODE="$PUBLIC_MODE" NANO_E2E_LOGICAL_CLOCK="${NANO_E2E_LOGICAL_CLOCK:-${NANO_E2E_LOGICAL_CLOCK_SOCKET:+1}}" \
  node --input-type=module - "$REPO_ROOT/apps/im-server/lib/main.js" "$IM_PORT" "$WT_ROOT" <<'JS'
import {spawn,execFileSync} from 'node:child_process';
import {openSync,closeSync,writeFileSync} from 'node:fs';
const root=process.argv[4],log=openSync(root+'/.im.log','a');
const child=spawn(process.execPath,[process.argv[2],process.env.IM_PUBLIC_MODE==='1'?'public-server':'serve','--host','127.0.0.1','--port',process.argv[3]],{cwd:root,env:process.env,detached:true,stdio:['ignore',log,log]});
writeFileSync(root+'/.im.pid',String(child.pid));
writeFileSync(root+'/.im.process-start',execFileSync('ps',['-p',String(child.pid),'-o','lstart=']));
closeSync(log);child.unref();
JS

# Readiness means the real TypeScript center has completed startup.
IM_READINESS_STARTED_SECONDS=$SECONDS
IM_PID="$(cat "$WT_ROOT/.im.pid")"
while true; do
  # A retained preview port may now belong to another local service.
  if { [[ -z "$PREVIEW_URL" ]] || lsof -nP -a -p "$IM_PID" -iTCP:"$IM_PORT" -sTCP:LISTEN >/dev/null; } &&
     curl -sf "http://127.0.0.1:$IM_PORT/health" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$IM_PID" 2>/dev/null; then
    echo "IM process exited during startup; see $WT_ROOT/.im.log" >&2
    tail -30 "$WT_ROOT/.im.log" >&2 || true
    exit 1
  fi
  if (( SECONDS - IM_READINESS_STARTED_SECONDS >= IM_READINESS_TIMEOUT_SECONDS )); then
    echo "IM readiness timed out after ${IM_READINESS_TIMEOUT_SECONDS}s; see $WT_ROOT/.im.log" >&2
    tail -30 "$WT_ROOT/.im.log" >&2 || true
    exit 1
  fi
  sleep "$IM_READINESS_POLL_SECONDS"
done

if [[ $RESUME -eq 0 ]]; then
  # Explicit local admission; public registration intentionally stays pending.
  IM_JWT_SECRET="$JWT_SECRET" node "$REPO_ROOT/apps/im-server/lib/main.js" init_admin \
    --username nano --password "$ADMIN_PASSWORD" --display-name "Test User" \
    --db-path "$WT_ROOT/data/im_service.sqlite3"

  # The native CLI completes device proof and persists its runtime credential.
  node "$REPO_ROOT/apps/node/lib/cli.js" bind --config "$WT_CFG" --auto-bind
fi
node "$REPO_ROOT/apps/node/lib/cli.js" start --config "$WT_CFG"
node --input-type=module - "$WT_ROOT/.gateway-state.json" "$WT_ROOT/.gateway.pid" <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
writeFileSync(process.argv[3],String(JSON.parse(readFileSync(process.argv[2],'utf8')).pid));
JS

# Readiness requires the expected node to be online under the admitted owner.
# A successful proof alone is insufficient: registration and config sync follow it.
ADMIN_PASSWORD="$ADMIN_PASSWORD" E2E_RESUME="$RESUME" IM_E2E_URL="http://127.0.0.1:$IM_PORT" E2E_NODE_ID="$NODE_ID" E2E_GATEWAY_PID="$(cat "$WT_ROOT/.gateway.pid")" E2E_PROFILE="$E2E_PROFILE" E2E_CONFIG="$WT_CFG" E2E_EXPLICIT_CONFIG="$MAIN_CONFIG_EXPLICIT" PYTHONPATH="$REPO_ROOT" python - <<'PYREADY'
import os, time, httpx
from pathlib import Path
with httpx.Client(base_url=os.environ["IM_E2E_URL"], trust_env=False) as client:
    login = client.post("/im/v1/auth/login", json={"username": "nano", "password": os.environ["ADMIN_PASSWORD"]})
    login.raise_for_status()
    pair = login.json()
    client.headers["Authorization"] = "Bearer " + pair["access_token"]
    for _ in range(60):
        os.kill(int(os.environ["E2E_GATEWAY_PID"]), 0)
        response = client.get("/im/v1/nodes")
        response.raise_for_status()
        if any(node["node_id"] == os.environ["E2E_NODE_ID"] and node["owner_id"] == pair["user"]["owner_id"] and node["status"] == "online" for node in response.json()):
            break
        time.sleep(0.5)
    else:
        raise SystemExit("Gateway did not register online within 30s; inspect .gateway.log")
    if os.environ["E2E_RESUME"] == "1":
        raise SystemExit(0)
    client.timeout = httpx.Timeout(60)
    if os.environ["E2E_PROFILE"] in {"default", "daily"}:
        from scripts.e2e_catalog import sync_default_tools
        sync_default_tools(client, Path(os.environ["E2E_CONFIG"]), explicit_config=os.environ["E2E_EXPLICIT_CONFIG"] == "1")
    if os.environ["E2E_PROFILE"] == "daily":
        from scripts.e2e_daily import seed
        seed(client, Path(os.environ["E2E_CONFIG"]), pair["user"])
PYREADY

if [[ $FEISHU_LOCK_HELD -eq 1 ]]; then
  printf 'worktree=%s\npid=%s\n' "$WT_ROOT" "$(cat "$WT_ROOT/.gateway.pid")" > "$FEISHU_LOCK_DIR/owner"
  FEISHU_LOCK_HELD=0
  trap - EXIT
fi

# Optional Vite is owned by this stack, with the same process-birth guard as IM.
if [[ $START_VITE -eq 1 ]]; then
  VITE_IM_PROXY_TARGET="$IM_URL" node --input-type=module - "$REPO_ROOT/src/IM/frontend" "$VITE_PORT" "$WT_ROOT" <<'JS'
import {spawn,execFileSync} from 'node:child_process';
import {openSync,closeSync,writeFileSync} from 'node:fs';
const [frontend,port,root]=process.argv.slice(2),log=openSync(root+'/.vite.log','a');
const child=spawn(process.execPath,[frontend+'/node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',port,'--strictPort'],{cwd:frontend,env:process.env,detached:true,stdio:['ignore',log,log]});
writeFileSync(root+'/.vite.pid',String(child.pid));
writeFileSync(root+'/.vite.process-start',execFileSync('ps',['-p',String(child.pid),'-o','lstart=']));
closeSync(log);child.unref();
JS
  VITE_READINESS_STARTED_SECONDS=$SECONDS
  until curl -sf "$UI_URL/" >/dev/null; do
    if ! kill -0 "$(cat "$WT_ROOT/.vite.pid")" 2>/dev/null || (( SECONDS - VITE_READINESS_STARTED_SECONDS >= 30 )); then
      echo "Vite failed readiness; see $WT_ROOT/.vite.log; run e2e-down.sh --wt $WT_ROOT" >&2
      exit 1
    fi
    sleep 0.2
  done
fi

# ─── persist port map for follow-up curl / tests ─────────────────────────────

FEISHU_LOCK_ENV_LINE=""
if [[ "$E2E_PROFILE" == "feishu" ]]; then
  FEISHU_LOCK_ENV_LINE="export E2E_FEISHU_LISTENER_LOCK=$FEISHU_LOCK_DIR"
fi
WECHAT_E2E_ENV_LINE=""
if [[ -n "${NANO_WECHAT_E2E_BASE_URL:-}" ]]; then
  WECHAT_E2E_ENV_LINE="export NANO_WECHAT_E2E_BASE_URL=$NANO_WECHAT_E2E_BASE_URL"
fi
cat > "$PORT_MAP.tmp" <<EOF
# Generated by scripts/e2e-up.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)
# DSH uses a private stdio link; no runtime HTTP port.
# source this file in your shell, then curl with \$IM_URL.
export IM_PORT=$IM_PORT
export IM_URL=$IM_URL
export UI_URL=$UI_URL
export VITE_PORT=$VITE_PORT
export IM_JWT_SECRET=$JWT_SECRET
export NODE_ID=$NODE_ID
export VITE_IM_PROXY_TARGET=http://127.0.0.1:$IM_PORT
export E2E_PROFILE=$E2E_PROFILE
$FEISHU_LOCK_ENV_LINE
$WECHAT_E2E_ENV_LINE
EOF
mv "$PORT_MAP.tmp" "$PORT_MAP"

echo "e2e stack ready in $WT_ROOT"
echo "  IM   $IM_PORT  ($WT_ROOT/.im.log)"
echo "  GW   pid=$(cat "$WT_ROOT/.gateway.pid")  ($WT_ROOT/gateway.log)"
echo "  profile $E2E_PROFILE"
echo "  Browser $UI_URL (same-origin IM: $IM_URL)"
if [[ -n "$PREVIEW_URL" ]]; then
  echo "  Test account: nano (password file: $WT_ROOT/.e2e-preview-password)"
else
  echo "  Test account: nano / nano1234"
fi
if [[ $START_VITE -eq 1 ]]; then echo "  Vite $VITE_PORT ($WT_ROOT/.vite.log)"; fi
echo "source $WT_ROOT/.e2e-ports.env to expose ports"
echo "hint: source config $MAIN_CFG (copied into this isolated stack)"
echo "      product acceptance uses --profile daily (handoff: .e2e-daily.json)"
echo "      Feishu requires --feishu and the private profile documented in worktree-runtime.md"
