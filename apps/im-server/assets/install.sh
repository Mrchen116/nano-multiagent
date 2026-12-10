#!/usr/bin/env bash
set -euo pipefail
umask 077
NANO_ORIGIN=__NANO_ORIGIN__
NANO_ROOT="${NANO_INSTALL_ROOT:-$HOME/.nanoassistant}"
mkdir -p "$NANO_ROOT/downloads" "$NANO_ROOT/releases" "$NANO_ROOT/tooling"
NANO_TEMP=$(mktemp -d "$NANO_ROOT/downloads/install.XXXXXX")
trap 'rm -rf "$NANO_TEMP"' EXIT
trap 'echo "Installation paused. Your files are preserved. Run the same command to continue." >&2' ERR
hash_file() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}';
  else sha256sum "$1" | awk '{print $1}'; fi
}
fetch() { curl --disable --fail --location --silent --show-error --retry 2 --proto "=https,http" --proto-redir "=https,http" "$1" -o "$2"; }
fetch_package() { curl --disable --fail --location --silent --show-error --retry 2 --proto "=https" --proto-redir "=https" "$1" -o "$2"; }
echo '1/4 Preparing the computer runtime…'
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>=24||a===22&&b>=19?0:1)'; then
  NANO_NODE=$(command -v node)
else
  case "$(uname -s)" in Darwin) NANO_OS=darwin;; Linux) NANO_OS=linux;; *) echo 'Use macOS, Linux, or WSL on Windows.' >&2; exit 1;; esac
  case "$(uname -m)" in arm64|aarch64) NANO_ARCH=arm64;; x86_64|amd64) NANO_ARCH=x64;; *) echo 'Supported computers: arm64 or x64.' >&2; exit 1;; esac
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
  fetch_package 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.38.0/_install-rust.sh' "$NANO_TEMP/install-cua-driver.sh"
  test "$(hash_file "$NANO_TEMP/install-cua-driver.sh")" = '0be0bd269056a7c0c5b15e77ff6c64c880267d091957c97efc19103380e4aeb7'
  # The official installer sources its sibling before trying the live URL.
  fetch_package 'https://raw.githubusercontent.com/trycua/cua/cua-driver-rs-v0.38.0/libs/cua-driver/scripts/_install-common.sh' "$NANO_TEMP/_install-common.sh"
  test "$(hash_file "$NANO_TEMP/_install-common.sh")" = '0d5d4b023bfe9111db810b0fde2be23188b703a94093b438edc79b0af8f4b987'
  CUA_DRIVER_RS_VERSION=0.38.0 CUA_DRIVER_RS_TELEMETRY_ENABLED=0 \
    /bin/bash "$NANO_TEMP/install-cua-driver.sh" --no-modify-path --bin-dir "$NANO_ROOT/tooling/bin"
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
