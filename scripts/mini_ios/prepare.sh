#!/bin/bash
# One-time system-only setup. Never use a device that has run a PR as a template.
set -euo pipefail
[[ $(id -un) = nanoci ]]
cd "$HOME/mini-ios"
device=$(xcrun simctl create 'NanoIM blank 26.4' com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-26-4)
echo "$device" > preparing
xcrun simctl bootstatus "$device" -b
xcrun simctl shutdown "$device"
mv preparing template-26.4
