#!/usr/bin/env bash
# Build the static (client-only) Tallyx into ./out. Any static host can serve it.
#
#   npm run build:static
#   TALLYX_BASE_PATH=/tallyx npm run build:static    # hosted under a path
#
# Next's `output: 'export'` refuses route handlers and middleware, and the server build
# needs both, so the static build runs on a COPY of the source with the server-only paths
# removed. The real src/ tree is never modified; an interrupted build leaves only
# .static-stage/ behind (gitignored). The out/ directory is replaced only after a build succeeds.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE="$ROOT/.static-stage"

# What the stage is made of.
COPY=(src public next.config.ts tsconfig.json postcss.config.mjs package.json components.json changelog.json next-env.d.ts changes mcp-server/src)

# Server-only paths, relative to the stage. THE one list: the delete step and the check that
# follows it both read it. Add a new server-only path here and nowhere else.
SERVER_ONLY=(
  src/app/api                      # route handlers
  src/app/auth                     # OAuth callback route
  src/middleware.ts                # session middleware
  "src/app/(app)/settings/profile" # reads the account on a server
  "src/app/(auth)"                 # GitHub sign-in pages
)
# Stale generated files that must not ride along from a previous server build.
STALE=(public/sw.js public/sw.js.map public/CLAUDE.md)

die() { echo "build-static: $*" >&2; exit 1; }

cd "$ROOT"
export TALLYX_TARGET=static
export TALLYX_BASE_PATH="${TALLYX_BASE_PATH:-}"

rm -rf "$STAGE"
mkdir -p "$STAGE"
for item in "${COPY[@]}"; do
  [ -e "$item" ] || die "missing $item in the source tree"
  mkdir -p "$STAGE/$(dirname "$item")"
  cp -R "$item" "$STAGE/$item"
done

for p in "${SERVER_ONLY[@]}"; do rm -rf "${STAGE:?}/$p"; done
for p in "${STALE[@]}"; do rm -f "${STAGE:?}/$p"; done
find "$STAGE/src" \( -name '*.test.*' -o -name '*.spec.*' \) -delete
rm -f "$STAGE"/public/swe-worker-*.js

# The web manifest is not rewritten by Next: under a base path its absolute URLs must move too.
if [ -n "$TALLYX_BASE_PATH" ]; then
  node -e '
    const fs = require("fs");
    const base = process.argv[1].replace(/\/+$/, "").replace(/^\/*/, "/");
    const file = process.argv[2];
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const k of ["id", "start_url", "scope"]) if (typeof m[k] === "string" && m[k].startsWith("/")) m[k] = base + m[k];
    for (const i of m.icons ?? []) if (i.src.startsWith("/")) i.src = base + i.src;
    fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n");
  ' "$TALLYX_BASE_PATH" "$STAGE/public/manifest.json"
fi

# Fail loudly rather than hand Next a half-stripped tree.
for p in "${SERVER_ONLY[@]}"; do
  [ ! -e "$STAGE/$p" ] || die "server-only path still in the stage: $p"
done
if [ -n "$(find "$STAGE/src" \( -name '*.test.*' -o -name '*.spec.*' \) -print -quit)" ]; then
  die "test files still in the stage"
fi

( cd "$STAGE" && "$ROOT/node_modules/.bin/next" build )

# Static exports cannot set response headers. Emit them as _headers (Netlify / Cloudflare Pages)
# from src/lib/securityHeaders.ts; other hosts must set the same headers themselves.
# TALLYX_CONNECT_SRC: extra CSP connect-src origins (space separated), e.g. your relay's origin. Unset, it
# is the shared relay the app offers by itself (and its earlier address, which older libraries record);
# set it empty to allow no other origin.
# A build with report settings (TALLYX_REPORT_*, see src/lib/report/buildEnv.ts) may also call the report server.
node --input-type=module -e '
  const mod = await import(process.argv[1]);
  const { reportSettingsFromEnv } = await import(process.argv[2]);
  const { reportBuildEnv } = await import(process.argv[4]);
  const report = reportSettingsFromEnv(reportBuildEnv(process.env));
  const connect = [process.argv[3], report ? new URL(report.endpoint).origin : ""].join(" ");
  process.stdout.write(mod.formatHeadersFile(mod.buildStaticSecurityHeaders(connect)));
' "$ROOT/src/lib/securityHeaders.ts" "$ROOT/src/lib/report/settings.ts" "${TALLYX_CONNECT_SRC-https://relay.tallyx.io https://relay.noet.online}" "$ROOT/src/lib/report/buildEnv.ts" > "$STAGE/out/_headers"
grep -q "frame-ancestors 'none'" "$STAGE/out/_headers" || die "out/_headers is missing the CSP"

[ -f "$STAGE/out/index.html" ] || die "build finished but out/index.html is missing"
[ -f "$STAGE/out/sw.js" ] || die "build finished but out/sw.js is missing"
for p in api auth login; do
  [ ! -e "$STAGE/out/$p" ] || die "server-only route leaked into the output: $p"
done

rm -rf "$ROOT/out"
mv "$STAGE/out" "$ROOT/out"
rm -rf "$STAGE"
echo "build-static: wrote $ROOT/out (base path: '${TALLYX_BASE_PATH:-}')"
