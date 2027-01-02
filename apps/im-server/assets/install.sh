#!/usr/bin/env bash
set -euo pipefail
umask 077
NANO_ORIGIN=__NANO_ORIGIN__
NANO_RELEASE_MODE=__NANO_RELEASE_MODE__
NANO_OFFLINE_PLATFORMS=__NANO_OFFLINE_PLATFORMS__
NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD=__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__
NANO_ROOT="${NANO_INSTALL_ROOT:-$HOME/.nanoassistant}"
mkdir -p "$NANO_ROOT/downloads" "$NANO_ROOT/releases" "$NANO_ROOT/tooling" "$NANO_ROOT/cache" "$NANO_ROOT/runtimes"
NANO_TEMP=$(mktemp -d "$NANO_ROOT/downloads/install.XXXXXX")
RUNTIME_STAGE=""
VERSION_STAGE=""
trap 'rm -rf "$NANO_TEMP" "${RUNTIME_STAGE:-}" "${VERSION_STAGE:-}"' EXIT
trap 'echo "Installation paused. Your files are preserved. Run the same command to continue." >&2' ERR
hash_file() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}';
  else sha256sum "$1" | awk '{print $1}'; fi
}
fetch() { curl --disable --fail --location --silent --show-error --retry 2 --proto "=https,http" --proto-redir "=https,http" "$1" -o "$2"; }
fetch_package() { curl --disable --fail --location --silent --show-error --retry 2 --proto "=https" --proto-redir "=https" "$1" -o "$2"; }
fetch_private_http() { curl --disable --fail --silent --show-error --retry 2 --proto "=http,https" --max-redirs 0 "$1" -o "$2"; }
fetch_strict() {
  case "$1" in
    https://*)
      fetch_package "$1" "$2"
      ;;
    http://*)
      if [ "${3:-0}" != "1" ]; then
        echo "Cleartext HTTP download is not allowed for $1" >&2
        return 1
      fi
      fetch_private_http "$1" "$2"
      ;;
    *)
      echo "Unsupported download URL: $1" >&2
      return 1
      ;;
  esac
}
# POSIX awk helper (no GNU extensions): extract a flat string field from JSON, or from a named nested object block.
json_extract_string() {
  awk -v block="$1" -v key="$2" '
    { buf = buf $0 "\n" }
    END {
      s = buf
      if (block != "") {
        pat = "\"" block "\""
        pos = index(s, pat)
        if (pos == 0) exit 1
        s = substr(s, pos + length(pat))
        brace = index(s, "{")
        if (brace == 0) exit 1
        s = substr(s, brace)
        depth = 0; in_str = 0; esc = 0; end_pos = 0
        for (i = 1; i <= length(s); i++) {
          c = substr(s, i, 1)
          if (in_str) {
            if (esc) { esc = 0 }
            else if (c == "\\") { esc = 1 }
            else if (c == "\"") { in_str = 0 }
          } else {
            if (c == "\"") { in_str = 1 }
            else if (c == "{") { depth++ }
            else if (c == "}") {
              depth--
              if (depth == 0) { end_pos = i; break }
            }
          }
        }
        if (end_pos == 0) exit 1
        s = substr(s, 1, end_pos)
      }
      kpat = "\"" key "\""
      pos = index(s, kpat)
      if (pos == 0) exit 1
      s = substr(s, pos + length(kpat))
      colon = index(s, ":")
      if (colon == 0) exit 1
      s = substr(s, colon + 1)
      q1 = index(s, "\"")
      if (q1 == 0) exit 1
      s = substr(s, q1 + 1)
      out = ""; esc = 0
      for (i = 1; i <= length(s); i++) {
        c = substr(s, i, 1)
        if (esc) { out = out c; esc = 0 }
        else if (c == "\\") { esc = 1 }
        else if (c == "\"") { print out; exit 0 }
        else { out = out c }
      }
      exit 1
    }
  ' "$3"
}
PAIRING_CODE=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --pairing-code)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo 'Missing value for --pairing-code' >&2
        exit 1
      fi
      PAIRING_CODE="$2"
      shift 2
      ;;
    --pairing-code=*)
      PAIRING_CODE="${1#--pairing-code=}"
      if [ -z "$PAIRING_CODE" ]; then
        echo 'Missing value for --pairing-code' >&2
        exit 1
      fi
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done
case "$(uname -s)" in Darwin) NANO_OS=darwin;; Linux) NANO_OS=linux;; *) echo 'Use macOS, Linux, or WSL on Windows.' >&2; exit 1;; esac
case "$(uname -m)" in arm64|aarch64) NANO_ARCH=arm64;; x86_64|amd64) NANO_ARCH=x64;; *) echo 'Supported computers: arm64 or x64.' >&2; exit 1;; esac
NANO_PLATFORM="headless-${NANO_OS}-${NANO_ARCH}"
NANO_PLATFORM_PUBLISHED=0
for p in $NANO_OFFLINE_PLATFORMS; do
  if [ "$p" = "$NANO_PLATFORM" ]; then
    NANO_PLATFORM_PUBLISHED=1
    break
  fi
done
if [ "$NANO_RELEASE_MODE" = "private" ] || [ "$NANO_PLATFORM_PUBLISHED" = "1" ]; then
  if [ "$NANO_PLATFORM_PUBLISHED" != "1" ]; then
    echo "This IM service does not publish an offline installer for ${NANO_OS}-${NANO_ARCH}. Published platforms: ${NANO_OFFLINE_PLATFORMS:-none}." >&2
    exit 1
  fi
  echo "1/4 Fetching the ${NANO_OS}-${NANO_ARCH} offline release manifest from your IM service…"
  MANIFEST_PATH="$NANO_TEMP/manifest.json"
  MANIFEST_URL="${NANO_ORIGIN}/install/manifest.${NANO_PLATFORM}.json"
  fetch_strict "$MANIFEST_URL" "$MANIFEST_PATH" "$NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD"
  DESC_URL=$(json_extract_string "" "download_url" "$MANIFEST_PATH")
  MANIFEST_SHA=$(json_extract_string "" "sha256" "$MANIFEST_PATH")
  case "$MANIFEST_SHA" in
    *[!0-9a-f]*|"") echo 'Invalid installation manifest checksum.' >&2; exit 1;;
  esac
  if [ "${#MANIFEST_SHA}" -ne 64 ] || [ -z "$DESC_URL" ]; then
    echo 'Invalid installation manifest metadata.' >&2; exit 1
  fi
  MANIFEST_BASE="${DESC_URL%/*}/"
  NANO_RELEASE="$NANO_ROOT/releases/$MANIFEST_SHA"
  if [ -f "$NANO_RELEASE/.ready" ] && [ -x "$NANO_RELEASE/runtime/bin/node" ] && [ -f "$NANO_RELEASE/apps/node/lib/cli.js" ]; then
    NANO_NODE="$NANO_RELEASE/runtime/bin/node"
    echo '2/4 Reusing verified offline installation…'
    echo '3/4 Runtime and dependencies already prepared.'
  else
    echo '2/4 Downloading verified offline descriptor and bundled runtime…'
    DESC_CACHE="$NANO_ROOT/cache/descriptor-${MANIFEST_SHA}.json"
    if [ ! -f "$DESC_CACHE" ] || [ "$(hash_file "$DESC_CACHE")" != "$MANIFEST_SHA" ]; then
      fetch_strict "$DESC_URL" "$NANO_TEMP/descriptor.json" "$NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD"
      if [ "$(hash_file "$NANO_TEMP/descriptor.json")" != "$MANIFEST_SHA" ]; then
        echo 'Descriptor verification failed. Your installation is unchanged. Run the same command to retry.' >&2
        exit 1
      fi
      mv "$NANO_TEMP/descriptor.json" "$DESC_CACHE"
    fi
    RUNTIME_URL=$(json_extract_string "runtime" "download_url" "$DESC_CACHE")
    RUNTIME_SHA=$(json_extract_string "runtime" "sha256" "$DESC_CACHE")
    case "$RUNTIME_SHA" in
      *[!0-9a-f]*|"") echo 'Invalid runtime checksum in descriptor.' >&2; exit 1;;
    esac
    if [ "${#RUNTIME_SHA}" -ne 64 ]; then
      echo 'Invalid runtime checksum length in descriptor.' >&2; exit 1
    fi
    case "$RUNTIME_URL" in
      "${MANIFEST_BASE}"*) ;;
      *) echo 'Runtime download URL does not match trusted release base.' >&2; exit 1;;
    esac
    RUNTIME_ROOT="$NANO_ROOT/runtimes/$RUNTIME_SHA"
    if [ ! -f "$RUNTIME_ROOT/.ready" ] || [ ! -x "$RUNTIME_ROOT/bin/node" ]; then
      RUNTIME_CACHE="$NANO_ROOT/cache/${RUNTIME_SHA}-headless-runtime-${NANO_OS}-${NANO_ARCH}.tar.gz"
      if [ ! -f "$RUNTIME_CACHE" ] || [ "$(hash_file "$RUNTIME_CACHE")" != "$RUNTIME_SHA" ]; then
        fetch_strict "$RUNTIME_URL" "$NANO_TEMP/runtime.tar.gz" "$NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD"
        if [ "$(hash_file "$NANO_TEMP/runtime.tar.gz")" != "$RUNTIME_SHA" ]; then
          echo 'Runtime download verification failed. Your installation is unchanged. Run the same command to retry.' >&2
          exit 1
        fi
        mv "$NANO_TEMP/runtime.tar.gz" "$RUNTIME_CACHE"
      fi
      RUNTIME_STAGE=$(mktemp -d "$NANO_ROOT/runtimes/.runtime-stage.XXXXXX")
      tar -xzf "$RUNTIME_CACHE" -C "$RUNTIME_STAGE"
      chmod 0755 "$RUNTIME_STAGE/bin/node"
      "$RUNTIME_STAGE/bin/node" "$RUNTIME_STAGE/layout.mjs" runtime "$RUNTIME_STAGE" "$RUNTIME_ROOT"
      touch "$RUNTIME_STAGE/.ready"
      if [ ! -e "$RUNTIME_ROOT" ]; then
        mv "$RUNTIME_STAGE" "$RUNTIME_ROOT"
      else
        rm -rf "$RUNTIME_STAGE"
      fi
      RUNTIME_STAGE=""
    fi
    NANO_NODE="$RUNTIME_ROOT/bin/node"
    echo '3/4 Verifying release metadata and assembling offline package…'
    APP_META=$("$NANO_NODE" -e '
const fs = require("fs");
const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const d = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const platform = process.argv[3];
const base = process.argv[4];
const mode = process.argv[5];
const expectedPkg = `${platform}.json`;
if (!m || !d || m.platform !== platform || m.package !== expectedPkg
  || m.updater_protocol !== 1 || m.data_epoch !== 1
  || d.version !== m.version || d.source_commit !== (m.source_commit || m.version)
  || d.updater_protocol !== 1 || d.data_epoch !== 1
  || m.download_url !== base + expectedPkg
  || (mode === "private" && m.release_base_url !== base)) {
  console.error("Invalid offline release manifest or descriptor."); process.exit(1);
}
if (!d.runtime || !d.app || !/^[a-f0-9]{64}$/.test(d.runtime.sha256 || "") || !/^[a-f0-9]{64}$/.test(d.app.sha256 || "")
  || d.runtime.download_url !== base + d.runtime.name || d.app.download_url !== base + d.app.name) {
  console.error("Invalid offline archive URLs or checksums."); process.exit(1);
}
console.log(d.app.sha256 + " " + d.app.name + " " + d.app.download_url);
' "$MANIFEST_PATH" "$DESC_CACHE" "$NANO_PLATFORM" "$MANIFEST_BASE" "$NANO_RELEASE_MODE")
    read -r APP_SHA APP_NAME APP_URL <<< "$APP_META"
    APP_CACHE="$NANO_ROOT/cache/${APP_SHA}-${APP_NAME}"
    if [ ! -f "$APP_CACHE" ] || [ "$(hash_file "$APP_CACHE")" != "$APP_SHA" ]; then
      fetch_strict "$APP_URL" "$NANO_TEMP/app.tar.gz" "$NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD"
      if [ "$(hash_file "$NANO_TEMP/app.tar.gz")" != "$APP_SHA" ]; then
        echo 'Application archive verification failed. Your installation is unchanged. Run the same command to retry.' >&2
        exit 1
      fi
      mv "$NANO_TEMP/app.tar.gz" "$APP_CACHE"
    fi
    APP_EXTRACT="$NANO_TEMP/app-extract"
    VERSION_STAGE=$(mktemp -d "$NANO_ROOT/releases/.version-stage.XXXXXX")
    mkdir -p "$APP_EXTRACT"
    tar -xzf "$APP_CACHE" -C "$APP_EXTRACT"
    "$NANO_NODE" -e '
const fs = require("fs"), path = require("path");
const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const p = JSON.parse(fs.readFileSync(path.join(process.argv[2], ".nano-release.json"), "utf8"));
const base = process.argv[3];
const mode = process.argv[4];
if (p.updater_protocol !== 1 || p.data_epoch !== 1 || p.source_commit !== (m.source_commit || m.version)) {
  throw Error("Package metadata mismatch");
}
if (mode === "private") {
  const trusted = typeof p.trusted_release_base_url === "string" ? p.trusted_release_base_url : "";
  if (!trusted || !base.startsWith(trusted)) {
    throw Error("Package trusted_release_base_url does not match release base");
  }
}
' "$MANIFEST_PATH" "$APP_EXTRACT" "$MANIFEST_BASE" "$NANO_RELEASE_MODE"
    "$NANO_NODE" "$RUNTIME_ROOT/layout.mjs" version "$VERSION_STAGE" "$NANO_RELEASE" "$RUNTIME_ROOT" "$APP_EXTRACT"
    cp "$MANIFEST_PATH" "$VERSION_STAGE/.release-manifest.json"
    if [ ! -e "$NANO_RELEASE" ]; then
      mv "$VERSION_STAGE" "$NANO_RELEASE"
      VERSION_STAGE=""
      if ! "$NANO_NODE" "$RUNTIME_ROOT/layout.mjs" verify "$NANO_RELEASE"; then
        rm -rf "$NANO_RELEASE"
        echo 'Offline package verification failed. Your installation is unchanged.' >&2
        exit 1
      fi
      printf '%s\n' "$MANIFEST_SHA" > "$NANO_RELEASE/.ready"
      touch "$NANO_RELEASE/.installed"
    else
      rm -rf "$VERSION_STAGE"
      VERSION_STAGE=""
      if [ ! -f "$NANO_RELEASE/.ready" ]; then
        "$NANO_NODE" "$RUNTIME_ROOT/layout.mjs" verify "$NANO_RELEASE"
        printf '%s\n' "$MANIFEST_SHA" > "$NANO_RELEASE/.ready"
        touch "$NANO_RELEASE/.installed"
      fi
    fi
  fi
  export PATH="$(dirname "$NANO_NODE"):$PATH"
  if [ "$NANO_OS" = "darwin" ] && [ ! -x /Applications/CuaDriver.app/Contents/MacOS/cua-driver ]; then
    echo 'Skipping optional public CuaDriver download in offline/private mode.'
  fi
else
  echo '1/4 Preparing the computer runtime…'
  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>=24||a===22&&b>=19?0:1)'; then
    NANO_NODE=$(command -v node)
  else
    fetch 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' "$NANO_TEMP/node-sums"
    NANO_NODE_ARCHIVE=$(awk -v suffix="-$NANO_OS-$NANO_ARCH.tar.gz" 'substr($2,length($2)-length(suffix)+1)==suffix {print $2;exit}' "$NANO_TEMP/node-sums")
    test -n "$NANO_NODE_ARCHIVE"
    fetch "https://nodejs.org/dist/latest-v24.x/$NANO_NODE_ARCHIVE" "$NANO_TEMP/node.tgz"
    NANO_EXPECTED=$(awk -v file="$NANO_NODE_ARCHIVE" '$2==file {print $1}' "$NANO_TEMP/node-sums")
    test "$(hash_file "$NANO_TEMP/node.tgz")" = "$NANO_EXPECTED"
    NANO_NODE_DIR="$NANO_ROOT/tooling/${NANO_NODE_ARCHIVE%.tar.gz}"
    if [ ! -f "$NANO_NODE_DIR/.complete" ]; then
      mkdir -p "$NANO_TEMP/runtime"
      tar -xzf "$NANO_TEMP/node.tgz" -C "$NANO_TEMP/runtime"
      NANO_STAGED_NODE="$NANO_TEMP/runtime/${NANO_NODE_ARCHIVE%.tar.gz}"
      "$NANO_STAGED_NODE/bin/node" --version >/dev/null
      PATH="$NANO_STAGED_NODE/bin:$PATH" "$NANO_STAGED_NODE/bin/npm" --version >/dev/null
      touch "$NANO_STAGED_NODE/.complete"
      # Only promote a complete runtime; a partial previous extraction is retryable.
      if [ -e "$NANO_NODE_DIR" ]; then mv "$NANO_NODE_DIR" "$NANO_TEMP/incomplete-node"; fi
      mv "$NANO_STAGED_NODE" "$NANO_NODE_DIR"
    fi
    NANO_NODE="$NANO_NODE_DIR/bin/node"
  fi
  export PATH="$(dirname "$NANO_NODE"):$PATH"
  if [ ! -f "$NANO_ROOT/tooling/node_modules/pnpm/bin/pnpm.cjs" ]; then
    npm install --prefix "$NANO_ROOT/tooling" --no-audit --no-fund pnpm@11.7.0
  fi
  NANO_PNPM="$NANO_ROOT/tooling/node_modules/pnpm/bin/pnpm.cjs"
  echo '2/4 Downloading the Nano version selected by your IM service from GitHub…'
  fetch "$NANO_ORIGIN/install/manifest.json" "$NANO_TEMP/manifest.json"
  NANO_METADATA=$("$NANO_NODE" -e '
const fs=require("fs");
const x=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const tag = typeof x?.version === "string" && /^[a-f0-9]{40}$/.test(x.version)
  ? `node-${x.version}`
  : typeof x?.version === "string" && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(x.version)
    && typeof x.source_commit === "string" && /^[a-f0-9]{40}$/.test(x.source_commit)
    ? `v${x.version}` : null;
if(!x || typeof x.version!=="string" || typeof x.sha256!=="string" || !tag || !/^[a-f0-9]{64}$/.test(x.sha256)
  || x.package!=="nano-node.tgz" || x.node_major!==24 || x.pnpm_version!=="11.7.0"
  || x.download_url!==`https://github.com/Mrchen116/nano-multiagent/releases/download/${tag}/nano-node.tgz`) {
  console.error("Invalid installation manifest. Please retry from your IM service."); process.exit(1);
}
console.log(x.sha256 + " " + x.download_url);
' "$NANO_TEMP/manifest.json")
  read -r NANO_HASH NANO_DOWNLOAD_URL <<< "$NANO_METADATA"
  NANO_RELEASE="$NANO_ROOT/releases/$NANO_HASH"
  if [ ! -f "$NANO_RELEASE/.installed" ]; then
    if ! fetch_package "$NANO_DOWNLOAD_URL" "$NANO_TEMP/nano-node.tgz"; then
      echo 'GitHub package download failed. Your installation is unchanged. Run the same command to retry.' >&2; exit 1
    fi
    if [ "$(hash_file "$NANO_TEMP/nano-node.tgz")" != "$NANO_HASH" ]; then
      echo 'Download verification failed. Please run the command again.' >&2; exit 1
    fi
    mkdir -p "$NANO_TEMP/package"
    tar -xzf "$NANO_TEMP/nano-node.tgz" -C "$NANO_TEMP/package"
    "$NANO_NODE" -e '
const fs=require("fs"),path=require("path");
const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(m.updater_protocol!==undefined) {
 const p=JSON.parse(fs.readFileSync(path.join(process.argv[2],".nano-release.json"),"utf8"));
 if(m.updater_protocol!==1||m.data_epoch!==1||p.updater_protocol!==1||p.data_epoch!==1||p.source_commit!==(m.source_commit||m.version)) throw Error("Package metadata mismatch");
}
' "$NANO_TEMP/manifest.json" "$NANO_TEMP/package"
    cp "$NANO_TEMP/manifest.json" "$NANO_TEMP/package/.release-manifest.json"
    echo '3/4 Installing dependencies in your private Nano folder…'
    (cd "$NANO_TEMP/package" && "$NANO_NODE" "$NANO_PNPM" install --prod --frozen-lockfile)
    # Verify the locked stdio backend in the staged release, before publishing it to the running node.
    if [ -f "$NANO_TEMP/package/packages/dsh-integration/lib/computer/browser.js" ]; then
      (cd "$NANO_TEMP/package/packages/dsh-integration" && "$NANO_NODE" node_modules/@playwright/mcp/cli.js --version >/dev/null)
    fi
    touch "$NANO_TEMP/package/.installed"
    # Reuse only complete installations; a failed attempt never replaces a running version.
    if [ ! -e "$NANO_RELEASE" ]; then mv "$NANO_TEMP/package" "$NANO_RELEASE"; fi
  fi
  if [ "$(uname -s)" = Darwin ] &&
     [ -f "$NANO_RELEASE/packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md" ] &&
     [ ! -x /Applications/CuaDriver.app/Contents/MacOS/cua-driver ]; then
    echo 'Installing CuaDriver for computer use…'
    fetch_package 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/_install-rust.sh' "$NANO_TEMP/install-cua-driver.sh"
    test "$(hash_file "$NANO_TEMP/install-cua-driver.sh")" = 'ca37a24099afa2f0e91e9aca4e434ed7d11f183cccb1828fe22e750183005440'
    # The official installer sources its sibling before trying the live URL.
    fetch_package 'https://raw.githubusercontent.com/trycua/cua/cua-driver-rs-v0.87.0/libs/cua-driver/scripts/_install-common.sh' "$NANO_TEMP/_install-common.sh"
    test "$(hash_file "$NANO_TEMP/_install-common.sh")" = '6479f2d41d70f5e72d255bcba62dd3e639abc82fe7451456e382d9a1a5711552'
    CUA_DRIVER_RS_VERSION=0.87.0 CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 \
      /bin/bash "$NANO_TEMP/install-cua-driver.sh" --no-modify-path --no-connect --no-test --bin-dir "$NANO_ROOT/tooling/bin"
  fi
fi
if [ -n "$PAIRING_CODE" ]; then
  echo '4/4 Pairing and starting this node…'
"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js" pair --im-service-url "$NANO_ORIGIN" --pairing-code "$PAIRING_CODE"
  echo 'Your node is paired and running. Return to Crewden to manage your assistants.'
else
  echo '4/4 Confirm this computer in your browser…'
"$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js" setup --im-service-url "$NANO_ORIGIN"
  echo 'Your computer is connected. Return to Nano to choose a model and create your assistant.'
fi
if [ "$(uname -s)" = Darwin ] && [ -f "$NANO_RELEASE/apps/node/lib/browser-pairing.js" ]; then
  echo 'To use your daily Chrome, install the official Playwright Extension and pair it on this computer.'
  printf '  "%s" "%s" browser pair\n' "$NANO_NODE" "$NANO_RELEASE/apps/node/lib/cli.js"
fi
