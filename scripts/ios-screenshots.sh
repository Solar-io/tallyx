#!/usr/bin/env bash
# App Store screenshots from a throwaway simulator, on example tasks.
#
#   scripts/ios-screenshots.sh [out-dir]     default docs/appstore/screenshots
#
# Default is the 6.9-inch iPhone (1320 x 2868). For the 6.3-inch set (1206 x 2622), pass an out-dir and
# IOS_SHOTS_DEVICE=com.apple.CoreSimulator.SimDeviceType.iPhone-17. The simulator is
# created here and deleted on exit; no other simulator is touched. Build output stays in $IOS_SHOTS_LANE.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/docs/appstore/screenshots}"
LANE="${IOS_SHOTS_LANE:-/tmp/yx-lanes/ios-shots}"
RUNTIME="${IOS_UI_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-27-0}"
DEVICE_TYPE="${IOS_SHOTS_DEVICE:-com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro-Max}"

UDID=""
cleanup() {
  [ -n "$UDID" ] && { xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true; xcrun simctl delete "$UDID" >/dev/null 2>&1 || true; }
}
trap cleanup EXIT

rm -rf "$LANE/shots" "$LANE/result.xcresult"
mkdir -p "$LANE/shots" "$OUT"

UDID="$(xcrun simctl create "tallyx-store-shots-$$" "$DEVICE_TYPE" "$RUNTIME")"
xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID" -b >/dev/null
xcrun simctl status_bar "$UDID" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3

# -xcconfig: the same server-free settings as the store archive, whatever Local.xcconfig says.
if ! TEST_RUNNER_TALLYX_STORE_SHOTS=1 TEST_RUNNER_TALLYX_UI_SHOTS="$LANE/shots" \
    xcodebuild test -project "$ROOT/tallyx-ios/Tallyx.xcodeproj" -scheme TallyxUITests \
    -destination "id=$UDID" -derivedDataPath "$LANE/dd" -xcconfig "$ROOT/tallyx-ios/Config/AppStore.xcconfig" \
    -only-testing:TallyxUITests/StoreScreenshots -resultBundlePath "$LANE/result.xcresult" \
    > "$LANE/run.log" 2>&1 || ! grep -q "Executed 1 test, with 0 failures" "$LANE/run.log"; then
  echo "ios-screenshots: failed, see $LANE/run.log" >&2
  exit 1
fi
cp "$LANE/shots/"0*.png "$OUT/"
ls "$OUT"
