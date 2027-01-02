#!/bin/bash
# Run manually in an idle, approved build workspace. Never publish from here.
set -euo pipefail
[[ $# == 4 || ( $# == 5 && "$5" == --build-only ) ]] || { echo "Usage: $0 SHA VERSION IM_IMAGE EXISTING_WORK_DIR [--build-only]" >&2; exit 2; }
[[ "$1" =~ ^[0-9a-f]{40}$ && "$2" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
[[ "$3" =~ ^ghcr\.io/mrchen116/crewden-im@sha256:[a-f0-9]{64}$ ]] || exit 2
script="$(cd "$(dirname "$0")/../.." && pwd)/packaging/desktop/macos/mac-candidate.sh"
if [[ "${5:-}" == --build-only && ! -f "$script" ]]; then script=packaging/desktop/macos/mac-candidate.sh; fi
repo="$(git rev-parse --show-toplevel)"
output="$(cd "$4" && pwd -P)"
umask 077
# Leave room for the Unix socket name under macOS SUN_LEN.
work="$(mktemp -d "$output/m.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/tmp"
env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" RUNNER_TEMP="$work/tmp" \
  CREWDEN_USAGE_RECEIVER_URL="${CREWDEN_USAGE_RECEIVER_URL:-}" CREWDEN_USAGE_WRITE_TOKEN="${CREWDEN_USAGE_WRITE_TOKEN:-}" \
  SHELL=/bin/bash HTTPS_PROXY="${HTTPS_PROXY:-}" https_proxy="${HTTPS_PROXY:-}" NO_PROXY=localhost,127.0.0.1 \
  RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" CARGO_HOME="$work/cargo" \
  npm_config_cache="$work/npm" pnpm_config_store_dir="$work/store" \
  XDG_CACHE_HOME="$work/cache" PIP_CACHE_DIR="$work/pip" CI=true \
  CARGO_BUILD_JOBS=2 RUST_TEST_THREADS=2 RELEASE_VERSION="$2" \
  CREWDEN_RELEASE_IM_IMAGE="$3" MACOS_CHANNEL=unnotarized \
  /bin/bash -euo pipefail -s -- "$repo" "$1" "$work" "$script" "${5:-}" <<'BUILD'
git clone -q --no-local --no-checkout --depth=1 "$1" "$3/source"
cd "$3/source"
git fetch -q --depth=1 origin "$2"
git checkout -q --detach "$2"
test "$(git rev-parse HEAD)" = "$2"
test "$(node -v)" = v24.22.3
test "$(pnpm -v)" = 11.7.0
[[ "$(python3 --version)" == "Python 3.12."* ]] || exit 2
rustc -Vv
python3 -m venv "$3/python"
export PATH="$3/python/bin:$PATH"
MACOSX_DEPLOYMENT_TARGET="$(jq -er '.bundle.macOS.minimumSystemVersion' apps/desktop/tauri.conf.json)"
export MACOSX_DEPLOYMENT_TARGET
bash "$4" build
python3 -m pip install -r packaging/desktop/macos/requirements.txt
bash "$4" package
if [[ "$5" != --build-only ]]; then
  bash "$4" verify
  bash "$4" lifecycle
fi
mv dist/desktop-macos-release "$3/candidate"
BUILD
shasum -a 256 "$work/candidate/"*
target="$work-result"
if [[ "${5:-}" == --build-only ]]; then target="$work-unchecked"; fi
mv "$work/candidate" "$target"
echo "Local rehearsal only: $target"
