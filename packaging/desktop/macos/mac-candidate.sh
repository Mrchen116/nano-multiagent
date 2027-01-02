#!/bin/bash
# Cloud and the dedicated release worker must execute the same checks.
set -eo pipefail
case "$1" in
  build)
    # The native host embeds ui-placeholder. The Web payload is added during packaging.
    # Only PR runners overlap compilation; the Mini release worker keeps its CPU budget.
    native_pid=""
    if [[ "${GITHUB_EVENT_NAME:-}" == pull_request ]]; then
      mkdir -p apps/desktop/capabilities
      cargo build --manifest-path apps/desktop/Cargo.toml --release --locked &
      native_pid=$!
      trap 'kill "$native_pid" 2>/dev/null || true' EXIT
    fi
    pnpm install --frozen-lockfile
    pnpm build
    pnpm exec vitest run apps/node/tests/platform-conformance.test.ts
    npm --prefix src/IM/frontend ci
    npm --prefix src/IM/frontend run build
    if [[ -n "$native_pid" ]]; then
      wait "$native_pid"
      trap - EXIT
    fi
    cargo test --manifest-path apps/desktop/Cargo.toml
    if [[ -z "$native_pid" ]]; then
      cargo build --manifest-path apps/desktop/Cargo.toml --release
    fi
    ;;
  package)
    python3 scripts/package-macos-desktop.py --out-dir dist/desktop-macos-release
    python3 packaging/desktop/verify-usage.py dist/desktop/Crewden.app/Contents/Resources/seed-archives
    ;;
  verify)
    python3 packaging/desktop/macos/distribution.py verify dist/desktop-macos-release --mode "$MACOS_CHANNEL"
    ;;
  lifecycle)
    APP="${2:-dist/desktop/Crewden.app}"
    ISO_ROOT="$(mktemp -d "${RUNNER_TEMP:-/tmp}/crewden-mac-smoke.XXXXXX")"
    HOST_PID=""
    cleanup_smoke() {
      if [ -n "$HOST_PID" ] && kill -0 "$HOST_PID" 2>/dev/null; then
        "$APP/Contents/MacOS/crewden-desktop" --isolated-root "$ISO_ROOT" --stop 2>/dev/null || true
        kill "$HOST_PID" 2>/dev/null || true
        wait "$HOST_PID" 2>/dev/null || true
      fi
      rm -rf "$ISO_ROOT"
    }
    trap cleanup_smoke EXIT
    IM_OFFICIAL_RELEASE_FALLBACK=0 PATH="/usr/bin:/bin:/usr/sbin:/sbin" "$APP/Contents/MacOS/crewden-desktop" --isolated-root "$ISO_ROOT" --headless-host &
    HOST_PID=$!
    HOST_READY=0
    for _ in $(seq 1 300); do
      if ! kill -0 "$HOST_PID" 2>/dev/null; then
        echo "Crewden.app headless host exited prematurely" >&2
        exit 1
      fi
      if python3 -c 'import json, pathlib, sys; p = pathlib.Path(sys.argv[1]); data = json.loads(p.read_text()) if p.is_file() else {}; raise SystemExit(0 if data.get("ready") is True and data.get("port") else 1)' "$ISO_ROOT/desktop/host-state.json" 2>/dev/null; then
        HOST_READY=1
        break
      fi
      sleep 0.5
    done
    test "$HOST_READY" = "1"
    SOLO_IM_PID="$(python3 -c '
import http.cookiejar, json, pathlib, sys, urllib.request
root = pathlib.Path(sys.argv[1])
state = json.loads((root / "desktop/host-state.json").read_text())
jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
port = state["port"]
nonce = state["boot_nonce"]
opener.open(f"http://127.0.0.1:{port}/desktop/bootstrap?nonce={nonce}", timeout=5).read()
ctx = json.loads(opener.open(f"http://127.0.0.1:{port}/desktop/v1/context", timeout=5).read())
assert ctx["workspace_mode"] == "solo", ctx
assert ctx["solo_startup_state"] == "ready", ctx
pid_info = json.loads((root / "nano/solo-im/.solo-im.pid").read_text())
print(pid_info["pid"])
' "$ISO_ROOT")"
    kill -0 "$SOLO_IM_PID"
    SHA="${3:-}"
    if [[ -z "$SHA" ]]; then
      SHA="$(python3 -c 'import json; print(json.load(open("dist/desktop-macos-release/manifest.desktop-darwin-arm64.json"))["sha256"])')"
    fi
    NODE_BIN="$ISO_ROOT/desktop/versions/$SHA/runtime/bin/node"
    test "$("$NODE_BIN" -v)" = "v24.22.3"
    "$NODE_BIN" "$ISO_ROOT/desktop/versions/$SHA/apps/node/lib/cli.js" --help >/dev/null
    "$NODE_BIN" "$ISO_ROOT/desktop/versions/$SHA/runtime/layout.mjs" verify "$ISO_ROOT/desktop/versions/$SHA"
    "$APP/Contents/MacOS/crewden-desktop" --isolated-root "$ISO_ROOT" --stop
    wait "$HOST_PID" || true
    HOST_PID=""
    test ! -e "$ISO_ROOT/nano/solo-im/.solo-im.pid"
    if kill -0 "$SOLO_IM_PID" 2>/dev/null; then exit 1; fi
    "$NODE_BIN" apps/desktop/tests/node-lifecycle.mjs "$APP/Contents/MacOS/crewden-desktop" "$ISO_ROOT/desktop/versions/$SHA"
    ;;
  *) exit 2 ;;
esac
