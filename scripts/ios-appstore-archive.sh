#!/usr/bin/env bash
# Archive Tallyx for iPhone for the App Store and write a signed .ipa. Uploads nothing.
#
#   scripts/ios-appstore-archive.sh [out-dir]     default /tmp/yx-lanes/ios-store
#
# Needs tallyx-ios/Config/Local.xcconfig (DEVELOPMENT_TEAM and, to let the store build send problem
# reports, the four TALLYX_REPORT_* lines) and, for the .ipa, an Apple account signed in to Xcode
# that can make distribution certificates. Server settings always come from Config/AppStore.xcconfig.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IOS="$ROOT/tallyx-ios"
OUT="${1:-/tmp/yx-lanes/ios-store}"
die() { echo "ios-appstore-archive: $*" >&2; exit 1; }

[ -f "$IOS/Config/Local.xcconfig" ] || die "no tallyx-ios/Config/Local.xcconfig (see Local.xcconfig.example)"
TEAM="$(sed -n 's/^DEVELOPMENT_TEAM *= *\([A-Z0-9]*\).*/\1/p' "$IOS/Config/Local.xcconfig" | tail -1)"
[ -n "$TEAM" ] || die "DEVELOPMENT_TEAM is empty in Config/Local.xcconfig"

rm -rf "$OUT/Tallyx.xcarchive" "$OUT/ipa"
mkdir -p "$OUT"

xcodebuild archive -project "$IOS/Tallyx.xcodeproj" -scheme Tallyx -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$OUT/Tallyx.xcarchive" -derivedDataPath "$OUT/dd" \
  -xcconfig "$IOS/Config/AppStore.xcconfig" -allowProvisioningUpdates > "$OUT/archive.log" 2>&1 \
  || die "archive failed, see $OUT/archive.log"

# What must be true of anything that goes to the store.
APP="$OUT/Tallyx.xcarchive/Products/Applications/Tallyx.app"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$APP/Info.plist" 2>/dev/null || true; }
[ -f "$APP/PrivacyInfo.xcprivacy" ] || die "the app has no privacy manifest"
[ "$(plist CFBundleIdentifier)" = io.tallyx.app ] || die "wrong bundle id: $(plist CFBundleIdentifier)"
[ "$(plist TallyxProdServerURL)" = https://tallyx.example.com ] || die "the build carries a server address"
[ -z "$(plist TallyxServerSignIn)$(plist TallyxSupabaseAnonKey)$(plist TallyxWebOrigin)" ] \
  || die "the build carries server sign-in settings"
[ -n "$(plist TallyxReportEndpoint)" ] || echo "note: this build cannot send problem reports"
echo "archived $OUT/Tallyx.xcarchive ($(plist CFBundleShortVersionString) build $(plist CFBundleVersion))"

cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$TEAM</string>
</dict></plist>
PLIST
# Xcode calls rsync for the .ipa and a Homebrew rsync on PATH makes it fail ("Copy failed").
PATH=/usr/bin:/bin:/usr/sbin:/sbin xcodebuild -exportArchive -archivePath "$OUT/Tallyx.xcarchive" -exportPath "$OUT/ipa" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" -allowProvisioningUpdates > "$OUT/ipa.log" 2>&1 \
  || die "the archive is built, but writing the App Store .ipa failed, see $OUT/ipa.log"
ls "$OUT/ipa"
