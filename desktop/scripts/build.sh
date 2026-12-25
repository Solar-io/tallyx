#!/usr/bin/env bash
# Build the Mac app. The universal .dmg lands in desktop/dist/.
#   desktop/scripts/build.sh          universal .dmg
#   desktop/scripts/build.sh test     Rust unit tests
# Needs cargo (rustup), Xcode (swift), node and npm. Without the settings below the app is signed ad-hoc only.
#   APPLE_SIGNING_IDENTITY    a "Developer ID Application" identity in the keychain
#   TALLYX_NOTARY_PROFILE     a `notarytool store-credentials` profile: notarize and staple
#   TALLYX_CARGO_FEATURES     `probe` makes a TEST-ONLY build (see src/probe.rs); never publish it
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d /opt/homebrew/opt/rustup/bin ] && PATH="/opt/homebrew/opt/rustup/bin:$PATH"
[ -d "$HOME/.cargo/bin" ] && PATH="$PATH:$HOME/.cargo/bin"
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
