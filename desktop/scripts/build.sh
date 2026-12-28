#!/usr/bin/env bash
# Build the Mac app. The universal .dmg lands in desktop/dist/.
#   desktop/scripts/build.sh          universal .dmg
#   desktop/scripts/build.sh test     Rust unit tests
# Needs cargo (rustup), Xcode (swift), node and npm. Without the settings below the app is signed ad-hoc only.
#   APPLE_SIGNING_IDENTITY    a "Developer ID Application" identity in the keychain
#   TALLYX_NOTARY_PROFILE     a `notarytool store-credentials` profile: notarize and staple
#   TALLYX_CARGO_FEATURES     `probe` makes a TEST-ONLY build (see src/probe.rs); never publish it
# The .dmg build stops unless all four TALLYX_REPORT_* settings are found (docs: "Report a problem").
#   TALLYX_ALLOW_NO_REPORT=1  build without them: the app can copy a report but not send it
#   TALLYX_REPORT_HANDOFF     a KEY=value file of them, relative to the repo root; read once, then deleted
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d /opt/homebrew/opt/rustup/bin ] && PATH="/opt/homebrew/opt/rustup/bin:$PATH"
[ -d "$HOME/.cargo/bin" ] && PATH="$PATH:$HOME/.cargo/bin"
# Settings sent along from the machine that started a remote build.
if [ -n "${TALLYX_REPORT_HANDOFF:-}" ]; then
  while IFS= read -r line; do
    case "$line" in TALLYX_REPORT_*=*) export "${line?}" ;; esac
  done <"../$TALLYX_REPORT_HANDOFF"
  rm -f "../$TALLYX_REPORT_HANDOFF"
fi
# Checked before anything slow: an app built without them looks fine and cannot send a report.
# report-env.mjs prints the settings, the signing key included: only count its lines.
if [ "${1:-}" != test ] && [ "${TALLYX_ALLOW_NO_REPORT:-}" != 1 ] &&
  ! node --no-warnings ../scripts/report-env.mjs | grep -c . >/dev/null; then
  echo "build.sh: the Report a problem settings (TALLYX_REPORT_ENDPOINT, _PUBKEY, _KEY_ID, _HMAC) are missing or invalid." >&2
  echo "Provide all four in the environment or in ~/.config/tallyx/report.env (docs/SELF_HOSTING.md)." >&2
  [ ! -f scripts/release.sh ] || echo "To build on another machine with this one's settings: desktop/scripts/release.sh" >&2
  echo "To build an app that cannot send reports: TALLYX_ALLOW_NO_REPORT=1 desktop/scripts/build.sh" >&2
  exit 1
fi
[ -d ../node_modules/.bin ] || (cd .. && npm ci --no-audit --no-fund)
node scripts/stage-web.mjs
if [ "${1:-}" = test ]; then
  cargo test --manifest-path src-tauri/Cargo.toml
  exit
fi

VERSION="$(node -p 'require("../package.json").version')"
TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/src-tauri/target}"
TRIPLE=universal-apple-darwin
BUNDLE="$TARGET_DIR/$TRIPLE/release/bundle"
# The Tauri CLI is the exact version in package-lock.json, checked against its hashes.
npm ci --ignore-scripts --no-audit --no-fund
rustup target add aarch64-apple-darwin x86_64-apple-darwin
rm -rf "$BUNDLE"
mkdir -p dist
# The local network host (lanhost/, Swift) rides inside the app, which signs it like the app itself.
# Tauri wants one file per architecture and the universal one, named by target.
HOST_DIR="$TARGET_DIR/lanhost"
mkdir -p "$HOST_DIR/bin"
for arch in arm64 x86_64; do
  swift build -c release --package-path lanhost --scratch-path "$HOST_DIR/$arch" --triple "$arch-apple-macosx14.0"
  rust_arch="${arch/arm64/aarch64}"
  cp "$HOST_DIR/$arch/release/tallyx-lanhost" "$HOST_DIR/bin/tallyx-lanhost-$rust_arch-apple-darwin"
done
lipo -create "$HOST_DIR"/bin/tallyx-lanhost-{aarch64,x86_64}-apple-darwin \
  -output "$HOST_DIR/bin/tallyx-lanhost-$TRIPLE"
./node_modules/.bin/tauri build --config "{\"version\":\"$VERSION\",\"bundle\":{\"externalBin\":[\"$HOST_DIR/bin/tallyx-lanhost\"]}}" \
  --target "$TRIPLE" --bundles app ${TALLYX_CARGO_FEATURES:+--features "$TALLYX_CARGO_FEATURES"}
APP="$BUNDLE/macos/Tallyx.app"

# Notarization. The app is stapled before it goes into the image, so the copy the user drags out
# opens with no network; then the image is stapled too.
notarize() { # <file to submit> <thing to staple>
  local out
  # `notarytool submit --wait` can exit 0 on an Invalid result: the status line is the verdict.
  out="$(xcrun notarytool submit "$1" --keychain-profile "$TALLYX_NOTARY_PROFILE" --wait 2>&1)" || true
  echo "$out"
  grep -qE '^ *status: Accepted' <<<"$out" || { echo "notarization was not accepted: $1" >&2; exit 1; }
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
if [ -n "${TALLYX_NOTARY_PROFILE:-}" ]; then
  : "${APPLE_SIGNING_IDENTITY:?notarizing needs APPLE_SIGNING_IDENTITY}"
  ditto -c -k --keepParent "$APP" "$STAGE/Tallyx.zip"
  notarize "$STAGE/Tallyx.zip" "$APP"
  rm "$STAGE/Tallyx.zip"
fi

mkdir "$STAGE/image"
ditto "$APP" "$STAGE/image/Tallyx.app"
ln -s /Applications "$STAGE/image/Applications"
DMG="dist/tallyx_${VERSION}_universal${TALLYX_CARGO_FEATURES:+_$TALLYX_CARGO_FEATURES}.dmg"
rm -f dist/*.dmg
hdiutil create -volname Tallyx -srcfolder "$STAGE/image" -ov -format UDZO "$DMG"
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
  codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$DMG"
fi
if [ -n "${TALLYX_NOTARY_PROFILE:-}" ]; then
  notarize "$DMG" "$DMG"
fi
ls -l dist
