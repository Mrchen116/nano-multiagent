#!/bin/bash
set -euo pipefail
IOS_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
MODE="${1:-build}"
python3 "$IOS_ROOT/scripts/check-http-transports.py"
if [[ "$MODE" == test || "$MODE" == unit-test || "$MODE" == ci-build ]]; then
  pnpm --dir "$IOS_ROOT/../../.." exec tsx "$IOS_ROOT/scripts/tests/native-http-projections.ts"
fi
if [ "${NANO_IOS_SKIP_WEB_BUILD:-0}" != "1" ]; then
  pnpm --dir "$IOS_ROOT/../../.." --filter @nano/product-contracts build
  npm --prefix "$IOS_ROOT/../frontend" run build:ios-ui
fi
BUILD_REVISION="${NANO_IOS_BUILD_REVISION:-$(git -C "$IOS_ROOT" rev-parse --short=12 HEAD)}"
BUILD_ROOT="${NANO_IOS_BUILD_ROOT:-/tmp/nano-ios-build}"
case "$MODE" in
  ci-build)
    scheme=NanoIM
    if [[ "$NANO_IOS_JOURNEY" == true ]]; then
      scheme=NanoIMJourney
      pnpm --dir "$IOS_ROOT/../../.." --filter @nano/im-server build
    fi
    xcodebuild -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme "$scheme" NANO_IM_BUILD_REVISION="$BUILD_REVISION" \
      -destination "platform=iOS Simulator,id=${NANO_IOS_SIMULATOR_ID:?},arch=$(uname -m)" \
      -derivedDataPath "$BUILD_ROOT" ONLY_ACTIVE_ARCH=YES build-for-testing
    ;;
  build)
    xcodebuild -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme NanoIM NANO_IM_BUILD_REVISION="$BUILD_REVISION" -destination 'generic/platform=iOS Simulator' -derivedDataPath "$BUILD_ROOT" build
    ;;
  unit-test)
    DEVICE_ID="${NANO_IOS_SIMULATOR_ID:?Set NANO_IOS_SIMULATOR_ID to an available iPhone simulator UDID}"
    pnpm --dir "$IOS_ROOT/../../.." exec tsx "$IOS_ROOT/scripts/tests/contract-server.ts" -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme NanoIM NANO_IM_BUILD_REVISION="$BUILD_REVISION" -destination "platform=iOS Simulator,id=$DEVICE_ID" -derivedDataPath "$BUILD_ROOT" -only-testing:NanoIMTests test
    ;;
  test)
    DEVICE_ID="${NANO_IOS_SIMULATOR_ID:?Set NANO_IOS_SIMULATOR_ID to an available iPhone simulator UDID}"
    pnpm --dir "$IOS_ROOT/../../.." exec tsx "$IOS_ROOT/scripts/tests/contract-server.ts" -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme NanoIM NANO_IM_BUILD_REVISION="$BUILD_REVISION" -destination "platform=iOS Simulator,id=$DEVICE_ID" -derivedDataPath "$BUILD_ROOT" test
    ;;
  journey)
    DEVICE_ID="${NANO_IOS_SIMULATOR_ID:?Set NANO_IOS_SIMULATOR_ID to a fresh dedicated simulator}"
    pnpm --dir "$IOS_ROOT/../../.." --filter @nano/im-server build
    pnpm --dir "$IOS_ROOT/../../.." exec tsx "$IOS_ROOT/scripts/tests/contract-server.ts" \
      -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme NanoIMJourney NANO_IM_BUILD_REVISION="$BUILD_REVISION" \
      -destination "platform=iOS Simulator,id=$DEVICE_ID" -derivedDataPath "$BUILD_ROOT" \
      -only-testing:NanoIMUITests/LocalFirstLaunchUITests/testTeamSearchCreationAndPreferences test
    ;;
  archive)
    xcodebuild -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme NanoIM NANO_IM_BUILD_REVISION="$BUILD_REVISION" -destination 'generic/platform=iOS' -configuration Release -archivePath "$BUILD_ROOT/NanoIM.xcarchive" -derivedDataPath "$BUILD_ROOT" CODE_SIGNING_ALLOWED=NO archive
    STAGE="$(mktemp -d "$BUILD_ROOT/ipa.XXXXXX")"
    trap 'rm -rf "$STAGE"' EXIT
    mkdir -p "$STAGE/Payload"
    ditto "$BUILD_ROOT/NanoIM.xcarchive/Products/Applications/NanoIM.app" "$STAGE/Payload/NanoIM.app"
    ditto -c -k --keepParent "$STAGE/Payload" "$BUILD_ROOT/NanoIM-unsigned.ipa"
    /usr/bin/file "$STAGE/Payload/NanoIM.app/NanoIM"
    printf 'Unsigned IPA for AltStore re-signing: %s\n' "$BUILD_ROOT/NanoIM-unsigned.ipa"
    ;;
  *) printf 'Usage: %s [build|ci-build|unit-test|test|journey|archive]\n' "$0" >&2; exit 2 ;;
esac
