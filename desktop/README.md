# Tallyx desktop (Tauri, Mac)

The static build (`npm run build:static`) in a system web view. Build with
`desktop/scripts/build.sh` (signing settings are listed at its top); what users do to
install: [docs/INSTALL_MAC.md](../docs/INSTALL_MAC.md).

- **Never change the identifier (`online.tallyx.desktop`) or the address the app is served from
  (`tauri://localhost`).** The browser database is filed under both; changing either makes
  existing tasks disappear.
- The page reaches Rust only through the commands in `src-tauri/build.rs`, each also granted in
  `src-tauri/capabilities/main.json`. Its side of the bridge is `src/lib/desktop/`.
- Closing the window hides it; Quit quits. `--background` starts with the window hidden, and
  `tallyx mcp` is what an AI program runs.
- The content policy is written into each page by `scripts/stage-web.mjs`.
- Tests: `desktop/scripts/build.sh test` (Rust), `npm run test:unit` (page side).

## Sync through this Mac

`lanhost/` is a small Swift program (devsync's LAN host, from `tallyx-ios/Vendor/devsync`) that
`scripts/build.sh` builds for both architectures and puts inside the app, where it is signed and
notarized with it. The app runs it only while "Sync through this Mac" is on (`src-tauri/src/lanhost.rs`)
and it ends when the app does. It needs macOS 14 or later. To test it:

    swift build -c release --package-path desktop/lanhost --scratch-path /tmp/yx-lanes/lanhost
    TALLYX_LANHOST_BIN=/tmp/yx-lanes/lanhost/release/tallyx-lanhost npx vitest run tests/unit/devsync-machost.test.ts
