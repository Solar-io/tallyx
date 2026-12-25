#!/usr/bin/env bash
# Vendor the devsync sync library into src/vendor/devsync/ (B2_DESIGN section 1), plus the jsQR reader
# (Safari has no BarcodeDetector).
#   scripts/vendor-devsync.sh <devsync-repo-path> <rev>   build from <rev> and copy it in
#   scripts/vendor-devsync.sh --verify                    re-hash the vendored files against SHA256SUMS
# Needs bun (devsync's build), this repo's own node_modules/.bin/tsc, and npm for the one pinned jsQR tarball.
# jsQR ships in the app, so both the tarball and the file taken from it are pinned by hash below; a
# mismatch aborts. To move to another jsQR, change the version and both hashes together.
# Refuses a dirty devsync checkout or a rev it does not know. Scratch lives under /tmp/yx-lanes.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
DEST="$ROOT/src/vendor/devsync"

JSQR=jsqr@1.4.0
# npm integrity of the tarball, and sha256 of its dist/jsQR.js (jsqr.js without our one header line).
JSQR_INTEGRITY=sha512-dxLob7q65Xg2DvstYkRpkYtmKm2sPJ9oFhrhmudT1dZvNFFTlroai3AWSpLey/w5vMcLBXRgOJsbXpdN9HzU/A==
JSQR_SHA256=bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859

sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }

# Every vendored file except SHA256SUMS itself, as paths relative to $DEST, sorted.
list_files() { (cd "$DEST" && find . -type f ! -name SHA256SUMS | sed 's#^\./##' | LC_ALL=C sort); }

verify() {
  [ -f "$DEST/SHA256SUMS" ] || { echo "vendor-devsync: $DEST/SHA256SUMS is missing" >&2; return 1; }
  local bad=0 want got file
  while read -r want file; do
    [ -n "$file" ] || continue
    if [ ! -f "$DEST/$file" ]; then echo "missing: $file" >&2; bad=1; continue; fi
    got="$(sha_of "$DEST/$file")"
    [ "$got" = "$want" ] || { echo "modified: $file" >&2; bad=1; }
  done <"$DEST/SHA256SUMS"
  # a file that is not listed is also a change
  while read -r file; do
    grep -q "  $file\$" "$DEST/SHA256SUMS" || { echo "unlisted: $file" >&2; bad=1; }
  done < <(list_files)
  # SHA256SUMS is regenerated with the files, so jsQR is also held to the hash committed here
  if [ "$(tail -n +2 "$DEST/jsqr.js" 2>/dev/null | shasum -a 256 | awk '{print $1}')" != "$JSQR_SHA256" ]; then
    echo "modified: jsqr.js is not the pinned $JSQR" >&2; bad=1
  fi
  return $bad
}

if [ "${1:-}" = "--verify" ]; then
  if verify; then echo "vendor-devsync: ok"; else exit 1; fi
  exit 0
fi

[ $# -eq 2 ] || { echo "usage: $0 <devsync-path> <rev> | --verify" >&2; exit 2; }
SRC="$1"; REV="$2"
SHA="$(git -C "$SRC" rev-parse --verify --quiet "$REV^{commit}")" || { echo "vendor-devsync: unknown rev $REV in $SRC" >&2; exit 1; }
[ -z "$(git -C "$SRC" status --porcelain)" ] || { echo "vendor-devsync: $SRC has uncommitted changes" >&2; exit 1; }
command -v bun >/dev/null || { echo "vendor-devsync: bun is required" >&2; exit 1; }
TSC="$ROOT/node_modules/.bin/tsc"
[ -x "$TSC" ] || { echo "vendor-devsync: run npm install first (no $TSC)" >&2; exit 1; }

TMP="/tmp/yx-lanes/vendor-devsync-$$"
rm -rf "$TMP"; mkdir -p "$TMP/src"
trap 'rm -rf "$TMP"' EXIT
git -C "$SRC" archive "$SHA" | tar -x -C "$TMP/src"

(cd "$TMP/src/ts" && bun run build.ts "$TMP/dist" >/dev/null)
# Declaration emit is not blocked by type diagnostics in devsync's own source (merge.ts:144 reports one
# under tsc 5.9); print them and check that the declarations came out.
"$TSC" --declaration --emitDeclarationOnly --allowImportingTsExtensions --rewriteRelativeImportExtensions \
  --target ES2022 --module ESNext --moduleResolution bundler --lib ES2022,DOM --strict --skipLibCheck \
  --outDir "$TMP/types" "$TMP"/src/ts/src/*.ts || echo "vendor-devsync: tsc reported diagnostics above (declarations still emitted)" >&2
[ -f "$TMP/types/index.d.ts" ] || { echo "vendor-devsync: no declarations emitted" >&2; exit 1; }
# tsc leaves './x.ts' specifiers in .d.ts output, and a declaration file may not import a .ts file.
perl -pi -e "s#(from '\\./[A-Za-z0-9_-]+)\\.ts'#\$1.js'#g" "$TMP"/types/*.d.ts

mkdir -p "$TMP/npm" "$TMP/jsqr"
(cd "$TMP/npm" && npm pack --silent --registry https://registry.npmjs.org/ "$JSQR" >/dev/null)
GOT="sha512-$(openssl dgst -sha512 -binary "$TMP"/npm/jsqr-*.tgz | base64 | tr -d '\n')"
[ "$GOT" = "$JSQR_INTEGRITY" ] || { echo "vendor-devsync: $JSQR tarball integrity mismatch: $GOT" >&2; exit 1; }
tar -xzf "$TMP"/npm/jsqr-*.tgz -C "$TMP/jsqr"
[ "$(sha_of "$TMP/jsqr/package/dist/jsQR.js")" = "$JSQR_SHA256" ] || { echo "vendor-devsync: $JSQR dist/jsQR.js hash mismatch" >&2; exit 1; }

rm -rf "$DEST"; mkdir -p "$DEST/types"
cp "$TMP/dist/devsync.esm.js" "$DEST/devsync.esm.js"
cp "$TMP"/types/*.d.ts "$DEST/types/"
printf "export * from './types/index.js';\n" >"$DEST/devsync.esm.d.ts"

{ printf '/* %s (Apache-2.0). Vendored by scripts/vendor-devsync.sh: do not edit. */\n' "$JSQR"; cat "$TMP/jsqr/package/dist/jsQR.js"; } >"$DEST/jsqr.js"
printf '%s\n' \
  'declare function jsQR(data: Uint8ClampedArray, width: number, height: number): { data: string } | null;' \
  'export default jsQR;' >"$DEST/jsqr.d.ts"
cp "$TMP/jsqr/package/LICENSE" "$DEST/LICENSE.jsqr"
cp "$TMP/src/LICENSE" "$DEST/LICENSE"
printf 'devsync %s\n%s\n' "$SHA" "$(git -C "$SRC" log -1 --format=%cs "$SHA")" >"$DEST/VERSION"
(cd "$DEST" && list_files | while read -r f; do printf '%s  %s\n' "$(sha_of "$f")" "$f"; done >SHA256SUMS)
verify
echo "vendor-devsync: vendored $SHA into $DEST"
