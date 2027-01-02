#!/bin/bash
# Use one DerivedData tree but start a separate IM fixture for each test phase.
set -euo pipefail
IOS_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
create_simulator() {
  device=$(xcrun simctl create 'NanoIM CI' com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-26-4)
  echo "NANO_IOS_SIMULATOR_ID=$device" >> "$GITHUB_ENV"
}
case "${1:-}" in
  prepare)
    create_simulator
    exit 0
    ;;
  regular) scheme=NanoIM; target=NanoIMTests ;;
  journey) scheme=NanoIMJourney; target=NanoIMUITests/LocalFirstLaunchUITests/testTeamSearchCreationAndPreferences ;;
  *) exit 2 ;;
esac

device="${NANO_IOS_SIMULATOR_ID:?Run ci-test.sh prepare first}"
log=$(mktemp)
trap 'rm -f "$log"' EXIT
# Preserve the last redacted test line when the worker terminates a stalled phase.
buffer=-u
if [[ $OSTYPE == darwin* ]]; then buffer=-l; fi
for attempt in 1 2; do
  if pnpm --dir "$IOS_ROOT/../../.." exec tsx "$IOS_ROOT/scripts/tests/contract-server.ts" \
    -project "$IOS_ROOT/NanoIM.xcodeproj" -scheme "$scheme" -derivedDataPath "${NANO_IOS_BUILD_ROOT:-/tmp/nano-ios-build}" \
    -destination "platform=iOS Simulator,id=$device" "-only-testing:$target" test-without-building 2>&1 |
    sed "$buffer" -E "s/Type '[^']*' into/Type '[redacted]' into/g; s/ios-contract-admin|isolated-contract-password/[redacted]/g" | tee "$log"; then
    exit 0
  fi
  # Never replay a started test, including UI interaction or server assertion failures.
  if [[ $attempt == 2 ]] || ! grep -Eq 'Unable to boot the Simulator|Failed to boot simulator device' "$log" ||
    grep -Eq 'Test (Case|Suite)|XCTAssert|Testing started|Test run started|AssertionError.*(Missing|Expected)' "$log"; then
    exit 1
  fi
  echo "::warning::Simulator failed to boot before $1 tests. Retrying this phase once on a new simulator."
  xcrun simctl delete "$device"
  create_simulator
done
