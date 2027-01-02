#!/bin/bash
# Invoked under sandbox-exec for a single verified merge revision.
set -euo pipefail
tools=$(dirname "$0")
export PATH="$tools/node/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export CI=true GIT_TERMINAL_PROMPT=0 npm_config_audit=false
export NODE_OPTIONS=--max-old-space-size=2048
export HTTPS_PROXY=http://127.0.0.1:7890 NO_PROXY=localhost,127.0.0.1,::1
export https_proxy="$HTTPS_PROXY" no_proxy="$NO_PROXY"
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.version GIT_CONFIG_VALUE_0=HTTP/1.1
export NANO_IOS_BUILD_REVISION="${1:0:12}" NANO_IOS_JOURNEY="$2"
export npm_config_cache="$NANO_SLOT/npm" pnpm_config_store_dir="$NANO_SLOT/pnpm"
export XDG_CACHE_HOME="$NANO_SLOT/cache"
export NANO_IOS_BUILD_ROOT="$NANO_SLOT/DerivedData" GITHUB_ENV="$PWD/session.env"
mark() {
  echo "Mini $(date -u +%FT%TZ) $1"
  touch "$GITHUB_ENV.$1"
}
# macOS Bash 3.2 does not apply errexit to a failed [[ ... ]] condition.
test "$(node -v)" = v24.22.3
test "$(pnpm -v)" = 11.7.0
sw_vers
[[ $(sw_vers -productVersion) == 26.* ]]
xcode_version=$(xcodebuild -version)
echo "$xcode_version"
[[ ${xcode_version%%$'\n'*} == "Xcode 26.4.1" ]]
xcrun --sdk macosx --show-sdk-version
mark download
mkdir source bin
# build.sh invokes xcodebuild on PATH. Avoid changing GitHub's parallelism.
# macOS rejects nested sandbox_apply for manifests and Swift macros.
# Keep the outer worker.sb restrictions for the entire build.
cat >bin/xcodebuild <<'WRAPPER'
#!/bin/bash
exec /usr/bin/xcodebuild -jobs 2 -IDEPackageSupportDisableManifestSandbox=1 \
  'OTHER_SWIFT_FLAGS=$(inherited) -disable-sandbox' "$@"
WRAPPER
chmod 700 bin/xcodebuild
export PATH="$PWD/bin:$PATH"
cd source
if [[ -f ../source.tar ]]; then
  [[ $(git get-tar-commit-id < ../source.tar) == "$1" ]] || exit 75
else
  curl -fsS --retry 2 --max-time 90 -o ../source.tar "https://codeload.github.com/Mrchen116/nano-multiagent/tar.gz/$1" || exit 75
fi
tar -xf ../source.tar --strip-components=1 || exit 75
unlink ../source.tar
mark sync
case "$NANO_TASK" in
  desktop|candidate)
    export PATH="$tools/rust/bin:$PATH"
    export CARGO_HOME="$NANO_SLOT/cargo" CARGO_TARGET_DIR="$NANO_SLOT/target"
    export CARGO_BUILD_JOBS=2 RUST_TEST_THREADS=2
    # Avoid the host Homebrew Node and the service account’s disabled login shell.
    export CREWDEN_NODE_BIN="$tools/node/bin/node" SHELL=/bin/bash
    rustc -Vv
    [[ $(rustc --version) =~ ^rustc[[:space:]][0-9]+\.[0-9]+\.[0-9]+[[:space:]] ]]
    cargo --version
    if [[ $NANO_TASK == candidate ]]; then
      export PATH="$tools/python/bin:$PATH"
      export RUNNER_TEMP="$TMPDIR" MACOS_CHANNEL=unsigned-test RELEASE_VERSION=""
      export CREWDEN_USAGE_RECEIVER_URL=https://stats.example.test/im/v1/usage/ingest
      export CREWDEN_USAGE_WRITE_TOKEN=candidate-only CREWDEN_RELEASE_IM_IMAGE=""
      export PIP_CACHE_DIR="$NANO_SLOT/cache/pip" PIP_DISABLE_PIP_VERSION_CHECK=1
      [[ $(python3 --version) == "Python 3.12."* ]]
      # Restore the exact commit object for packaging without sharing Git credentials.
      git init -q
      [[ $(base64 -D < ../commit | git hash-object -w -t commit --stdin) == "$1" ]]
      git update-ref --no-deref HEAD "$1"
      [[ $(git rev-parse HEAD) == "$1" ]]
      # Node packages tracked assets via git ls-files. Rebuild and verify the
      # index before any install step can generate additional files.
      git add -f .
      [[ $(git write-tree) == "$(git rev-parse 'HEAD^{tree}')" ]]
      MACOSX_DEPLOYMENT_TARGET=$(jq -er '.bundle.macOS.minimumSystemVersion' apps/desktop/tauri.conf.json)
      export MACOSX_DEPLOYMENT_TARGET
      python3 -m venv ../python
      export PATH="$PWD/../python/bin:$PATH"
      python3 -m pip install -r packaging/desktop/macos/requirements.txt
      # dmgbuild 2 attaches under /Volumes by default. Confine its writable
      # mount to this job's sandbox without granting access to other volumes.
      cat >../python/lib/python3.12/site-packages/sitecustomize.py <<'MOUNT'
import sys
if sys.argv[0].endswith("build-dmg.py"):
    import dmgbuild.core as core
    import tempfile
    original = core.run_tool
    def attach(args, *rest, **kwargs):
        if args[:3] == [core.DISKUTIL, "image", "attach"] and "--noMount" not in args:
            args = [*args[:-1], "--mountPoint", tempfile.mkdtemp(), args[-1]]
        return original(args, *rest, **kwargs)
    core.run_tool = attach
MOUNT
      # Keep the archive packager's downloads local to this PR execution slot.
      mkdir -p "$NANO_SLOT/cache/desktop-archives" .cache
      ln -s "$NANO_SLOT/cache/desktop-archives" .cache/desktop-archives
      script=packaging/desktop/macos/mac-candidate.sh
      mark build
      bash "$script" build || exit 1
      mkdir -p apps/desktop/target/release
      cp "$CARGO_TARGET_DIR/release/crewden-desktop" apps/desktop/target/release/
      mark package
      bash "$script" package || exit 1
      mark verify
      # Use the release verifier's installed-app lifecycle path. Both smoke
      # tests must run on the copy from the actual DMG, not a second app identity.
      python3 packaging/desktop/macos/distribution.py verify dist/desktop-macos-release \
        --mode "$MACOS_CHANNEL" --lifecycle || exit 1
      jq -e --arg sha "$1" '.source_commit == $sha' dist/desktop-macos-release/manifest.desktop-darwin-arm64.json
      COPYFILE_DISABLE=1 tar -cf ../candidate.tar -C dist/desktop-macos-release .
      mark done
    else
      bash .github/scripts/mac-wire.sh "$2" || exit 1
    fi
    exit 0
    ;;
  archive)
    [[ "$2" == false ]]
    pnpm install --frozen-lockfile || exit 1
    npm --prefix src/IM/frontend ci || exit 1
    ./src/IM/ios/scripts/build.sh archive || exit 1
    exit 0
    ;;
  ios) ;;
  *) exit 1 ;;
esac
/usr/bin/python3 -IB "$tools/sync_inputs.py" "$DEVELOPER_DIR" "$xcode_version" \
  "$(uname -mr)" "$(node -v)" "$(pnpm -v)"
mark install
pnpm install --frozen-lockfile --network-concurrency=6 --reporter=append-only || exit 75
npm --prefix src/IM/frontend ci || exit 75
mark resolve
xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIMJourney \
  -derivedDataPath "$NANO_IOS_BUILD_ROOT" -onlyUsePackageVersionsFromResolvedFile \
  -skipPackageUpdates -resolvePackageDependencies || exit 75
device=$(xcrun simctl clone "$NANO_TEMPLATE" 'NanoIM CI') || exit 75
echo "NANO_IOS_SIMULATOR_ID=$device" >>"$GITHUB_ENV"
export NANO_IOS_SIMULATOR_ID="$device"
mark build
./src/IM/ios/scripts/build.sh ci-build || exit 1
# Avoid overlapping first-boot migrations with another compiler and test host.
mark boot
xcrun simctl bootstatus "$device" -b || exit 75
# SpringBoard reports ready before the launch services burst has finished.
sleep 15
mark regular
./src/IM/ios/scripts/ci-test.sh regular || exit 1
if [[ "$NANO_IOS_JOURNEY" == true ]]; then
  NANO_IOS_SIMULATOR_ID=$(sed -n 's/^NANO_IOS_SIMULATOR_ID=//p' "$GITHUB_ENV" | tail -1)
  mark journey
  ./src/IM/ios/scripts/ci-test.sh journey || exit 1
fi
mark done
mv ../inputs.pending "$NANO_IOS_BUILD_ROOT/.inputs"
