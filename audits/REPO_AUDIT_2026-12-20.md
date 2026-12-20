# PhoneExplorer — Repository & App Audit

**Date:** 2026-12-20 (snapshot taken ~05:00–05:10 local time)
**Repo:** `/Volumes/XS1000/ZCodeProject/PhoneExplorer`
**Git:** branch `fix/audit-hardening`, HEAD `0196e3b` (= `main` = tag `v0.3.1`, 2026-12-12), **working tree dirty and being edited concurrently during the audit**
**Installed app:** `/Users/davidai/Applications/PhoneExplorer.app` — version 0.3.1, bundle id `com.phoneexplorer.app`
**Public repo:** `DansiDanutz/PhoneExplorer` (1 star, 0 forks, 1 open PR: #18 "v0.4.0")
**Size:** ~19.5k LOC TypeScript/TSX + 5.9k CSS in `src/`, 935 LOC `mcp/`, 1.8k LOC `scripts/`, 1.5k LOC docs. 50.9 MB tracked files, 58 MB `.git`.

---

## Verdict

A well-engineered, security-conscious Electron app. Typecheck, unit tests (159), production build, fake-adb E2E, MCP E2E and the packaged app all work. No critical runtime defect was found in the main code path.

The real problems are around **release hygiene and verification**, not the core app:

1. The installed 0.3.1 app is **Gatekeeper-rejected (not notarized)** and its `app.asar` was **built from an uncommitted working tree**, so it cannot be reproduced from tag `v0.3.1`.
2. The Electron E2E suites are **not isolated from a USB-attached phone**: with a real phone plugged in, `npm run e2e` auto-selects it, drives the physical device, and then fails (reproduced during this audit).
3. Tracked `.mcp.json` contains **author-machine absolute paths**, so Claude Code cannot start the MCP server for anyone else.
4. Docs still claim *"the only outbound requests are store pages you explicitly open"*, but 0.3.1 calls **api.github.com on every launch**.
5. Large test gaps around `manager.ts` (3.2k lines, 1 test), `bridge*.ts`, `scrcpy-mirror.ts`, the renderer and `mcp/`; no lint/format tooling; dev-toolchain npm advisories (14, incl. 1 critical, dev-only).

### Scorecard

| Area | Grade | Summary |
|---|---|---|
| Core app code | A− | Clean, strictly typed, defensive; good IPC boundary, CSP, sandbox, validation |
| Security posture | B+ | Strong Electron baseline and MCP bridge; a few low hardening gaps |
| Tests | B− | 159 tests / 21 files pass; strong on pure services, weak on orchestration + UI + bridge |
| CI | C+ | Green on macOS, but macOS-only, several untested paths, no lint/audit, E2E not device-isolated |
| Release / distribution | C | Installed build unnotarized + built from dirty tree; stale `dist/` variants; star-gated download |
| Docs | B− | Extensive and accurate in most places; outbound-network claim stale, some machine-specific notes |
| Repo hygiene | C+ | Large tracked media (film), stale branches, 14 uncommitted files, no formatter |
| Installed app (runtime) | A− | Launches, renders, demo lab works, MCP bridge live and token-protected |

---

## What was verified working

| Check | Result |
|---|---|
| `npm run typecheck` (strict, node + web) | Pass, 0 errors |
| `npx vitest run` | Pass: 21 files, 159 tests (508–743 ms) |
| `npm run build` (electron-vite) | Pass |
| `node scripts/e2e-real.mjs` (fake adb) | Pass |
| `node scripts/e2e-mcp.mjs` (MCP protocol + bridge) | Pass (`MCP_E2E_OK tools=110`, incl. local `agent-desktop` tools) |
| `node scripts/e2e.mjs` (demo) | **Failed** — see F2 |
| Packaged app launch `--demo --screenshot` | Pass, screenshot rendered correctly |
| Live packaged MCP bridge on port 49232 | `401` without token, `200` with bearer token |
| `npm audit --omit=dev` | 0 vulnerabilities |
| README + site relative links | 0 broken (57 README refs, 24 site refs) |
| Installed app code signature (`codesign --verify --deep --strict`) | Valid, Team `3RUJZ24Y76` |
| Installed app Gatekeeper (`spctl -a -vv`) | **Rejected: "Unnotarized Developer ID"** |
| Installed `app.asar` vs rebuild of working tree (05:04) | Byte-identical (main, preload, renderer) |
| Installed `app.asar` vs tag `v0.3.1` source | **Different** (includes uncommitted edits) |

---

## Findings

### P1 — High

#### F1. Installed app is unnotarized and was built from uncommitted source
- `spctl -a -vv /Users/davidai/Applications/PhoneExplorer.app` → `rejected / source=Unnotarized Developer ID`.
- `dist/usb-local/rollback-030/PhoneExplorer.app` (0.3.0) is `accepted / Notarized Developer ID`, so 0.3.1 regressed locally.
- Installed `Contents/Resources/app.asar` (sha256 `a44f2b24…`) equals `dist/usb-local/mac-arm64/PhoneExplorer.app`, and contains the uncommitted `hadOnlinePhone` fix and the new DeviceRail copy — i.e. it was built from the dirty working tree, not from tag `v0.3.1` (`0196e3b`).
- The binary and `icon.icns` in the installed copy were replaced and re-signed on Dec 17 17:34 (icon differs from `build/icon.icns`), after the release build.
- Meanwhile the GitHub release `v0.3.1` is titled **"PhoneExplorer 0.3.1 (notarized)"**, and the star-gate README copy promises "Signed and notarized by Apple".
- `dist/mac-arm64/PhoneExplorer.app` is a stale **0.2.0** build.

**Fix:** rebuild + notarize from a clean tag; verify with `spctl -a -vv` and `xcrun stapler validate`; delete or label the stale `dist/` variants; don't ship an app built from a dirty tree (add `git diff --quiet` check to the release step).

#### F2. E2E suites are not isolated from a real phone (and drive it)
- `scripts/e2e.mjs`, `e2e-models.mjs`, `e2e-gestures.mjs`, `e2e-library.mjs`, `showcase.mjs` set only `PHONEEXPLORER_DATA_DIR`; they do not pin `adbPath` (unlike `e2e-real.mjs`, which points at `scripts/fake-adb.mjs`).
- `DeviceManager.refreshDevices` auto-switches from the demo phone to the first online real device (`src/main/services/manager.ts:831`).
- Reproduced: with a Galaxy S24+ (`R3CX20LQRAX`) on USB, `node scripts/e2e.mjs` ran against the real phone, opened Play Store on it, and failed at `waiting for getByRole('button', { name: 'Open Spotify' })` — the test expects the demo phone. CI stays green because no phone is attached.
- The same applies to `e2e:gestures` / `e2e:library` / `e2e:models` / `showcase`: they can swipe and tap the user's physical phone.

**Fix:** pin `adbPath` in the test settings (a fake/absent path or a `PHONEEXPLORER_DISABLE_ADB=1` flag), or launch with a forced demo flag; assert the active device is `demo-*` at test start.

### P2 — Medium

#### F3. Tracked `.mcp.json` hardcodes the author's machine
```json
"command": "/opt/homebrew/bin/node",
"args": ["/Users/davidai/Applications/PhoneExplorer.app/Contents/Resources/mcp/server.mjs"]
```
`.mcp.json` is committed and the README promises "Claude Code opened in this project will offer the phoneexplorer server". On any other machine both paths fail. The same file is unchanged in PR #18.
**Fix:** use `"command": "node"` with a repo-relative `mcp/server.mjs`, or document it as a local override.

#### F4. Docs claim no background network traffic; the app checks GitHub on every launch
- `README.md:361-363`: "No telemetry … The only outbound requests are the store pages you explicitly open".
- `docs/ARCHITECTURE.md:319`: "External store links are the only outbound traffic initiated by the app."
- Yet `src/main/update-ipc.ts` → `update-check.ts:9` calls `GET https://api.github.com/repos/DansiDanutz/PhoneExplorer/releases/latest` at startup whenever packaged (`src/main/index.ts:338`, `checkOnLaunch: !isAutomation`), cached for 6 h in `update-check.json`. Confirmed on this machine: `~/Library/Application Support/PhoneExplorer/update-check.json` exists.
- Also local-only services (Ollama `127.0.0.1:11434`, Laya `:31419`, ARTEMIS `:8000`, WebKit preview) are not mentioned in the privacy section.

**Fix:** update README/dossier to list the GitHub update check (and how to disable it), and mention local Ollama/Laya/ARTEMIS traffic.

#### F5. Node version claim vs `npm run audit`
- `package.json:52-53` `"engines": {"node": ">=20"}` and README "Requirements: Node 20+".
- `scripts/phone-audit.mjs` imports `.ts` modules directly from Node (`import … from '../src/main/services/cdp-bridge.ts'`), which works unflagged only on Node ≥ 22.18 (type stripping default). Node 20 fails with `ERR_UNKNOWN_FILE_EXTENSION`. On Node 26 it prints `MODULE_TYPELESS_PACKAGE_JSON` (no `"type": "module"`).
- Also `scripts/phone-audit.mjs` `runtime.openUrl` passes the spec URL raw to `adb shell`, unlike `adb.ts` (`shellQuote`); only the in-flight `audit-runner` change validates the URL.

**Fix:** bump `engines`/README to `>=22.18` (or run the audit CLI through `tsx`/`vite-node`/compiled JS), add `"type": "module"` or silence the warning, and quote URLs in the CLI runtime.

#### F6. Test coverage is thin where bugs actually live
- `src/main/services/manager.ts` (3,171 lines) is covered by exactly one test (`screenshot-library.test.ts`).
- No unit tests for `bridge.ts`, `bridge-automation.ts`, `bridge-audit.ts`, `mirror-ipc.ts`, `update-ipc.ts`, `scrcpy-mirror.ts`, `laya.ts`, `ocr.ts`, `index.ts`, the 5,994-line renderer, or `mcp/*.mjs` (only smoke E2E for MCP).
- E2E covers happy paths; there is no coverage threshold and no test for the new hardening paths.

**Fix:** add focused tests for bridge routes/auth, flow validation via bridge, `ScrcpyMirror` start/stop/restart, `validateBridgeOutputDir`, and a couple of renderer/unit hooks; consider a coverage floor for `src/main/services`.

#### F7. Dev-toolchain advisories
- `npm audit --omit=dev` → 0.
- `npm audit` → **14 vulnerable (12 moderate, 1 high, 1 critical)**, all under dev dependencies (`electron-builder` → `app-builder-lib` → `tar` advisories, plus others). Not shipped in the app, but CI/dev machines are exposed if they unpack untrusted archives.

**Fix:** `npm audit fix` (and bump `electron-builder` if needed); add `npm audit --omit=dev` to CI.

#### F8. Screenshot Library has no retention; index silently truncates
- Observed: `~/Pictures/PhoneExplorer` is **10 GB** — 6,189 PNGs, 90 MP4s, 69 artwork folders (`Recordings` 2.1 GB, `Artefacts` 1.5 GB).
- `writeScreenshotIndex` caps metadata at **300** items (`manager.ts:1348`); the UI scans only 160 files and returns 80 (`manager.ts:1446`, `manager.ts:1460`). Older items keep their files but lose caption/group/date metadata (fall back to `mtime` and "Phone screen").
- No setting or cleanup for recordings/video frames.

**Fix:** add a retention/size setting (e.g. keep last N days / X GB), paginate the Library instead of hard caps, keep index entries per-day or rotate.

#### F9. In-flight hardening changes behaviour without tests/docs
The uncommitted `fix/audit-hardening` edits (landing during this audit) are good security fixes, but they change MCP semantics:
- `phone_audit_run` now defaults `skipBackend: true` and disables `spec.backendCommand` unless `PHONEEXPLORER_ALLOW_AUDIT_BACKEND=1`; an explicit `skipBackend:false` with `backendCommand` throws.
- `outputDir` must now be inside temp or the Artefacts folder (`validateBridgeOutputDir`), or the call fails.
- `adb.launch`, audit `launch`/`open_url` now validate package names/URLs.
None of this is covered by new tests or documented in `docs/AUDIT.md` / `docs/MCP.md` yet.
**Fix:** add tests + docs before committing.

### P3 — Low / polish

- **Cross-platform gaps** (README advertises Windows/Linux for Android): CI is macOS-only; `mcp/server.mjs` only looks for `mcp-bridge.json` under `~/Library/Application Support/...` (needs `PHONEEXPLORER_BRIDGE_FILE` on Windows/Linux); `ios.ts:378` splits `PATH` on `':'`; `audit-library.ts` default root is `homedir()/Pictures/PhoneExplorer` (not XDG-aware) while the app uses `app.getPath('pictures')`.
- **Electron hardening (minor):** `NSAllowsArbitraryLoads=1` in `Info.plist`; entitlements use `disable-library-validation` + `allow-unsigned-executable-memory`; bridge token compared with `!==` (not constant-time) in `bridge.ts:229`; bridge always answers HTTP 500 even when routes set `statusCode: 400`; `update-check` status is returned from memory for the whole session after the first check.
- **No lint/format tooling:** no ESLint/Prettier config or scripts; strict `tsc` is the only static check.
- **CI:** builds 7× per run (`npm run e2e:*` each re-run `npm run build`); `e2e:web-preview` and `e2e:phone-artefacts` not run; the `xmllint .shots/scenes` step depends on test-generated files; no `npm audit`, no Windows/Linux job.
- **Repo bloat:** 50.9 MB tracked — `site/web/assets/film.mp4` 20 MB, `site/film` assets ~8 MB (incl. duplicate shot files), `docs/media/demo.gif` 4.5 MB and a duplicate `demo.mp4`; the HyperFrames film project lives inside the app repo.
- **Repo hygiene:** 6 stale local branches + 16 remote feature branches; `dist/` holds three different builds; `docs/MCP.md` ends with a machine-specific "Confirmed status on this machine" section; `mcp/package.json` and MCP `serverInfo` were pinned at 0.1.0 (in-flight fix reads `package.json`); docs say "35 phone tools" but "validated … (tools: 15)" elsewhere.
- **Public release friction:** the repo has 1 star, so the README "Download for Mac" button is still locked at 100 stars even though v0.3.1 mac artifacts are published in Releases. PR #18 sets `STAR_GOAL = 0` to fix it, but is unmerged.
- **Open PR #18 (v0.4.0):** 8 commits, 66 files, +7,396/−440, version 0.4.0, 30 test files / 192 tests claimed; Vercel previews green; Codex review reported unresolved findings; PR text says v0.4.0 but it still contains the same absolute-path `.mcp.json`. It is not part of `main` (0.3.1).

---

## Working tree state at snapshot (uncommitted)

Branch `fix/audit-hardening` at `0196e3b` with 14 modified files (mtime 05:06–05:08, edited while this audit ran):
`.gitignore`, `mcp/audit-tools.mjs`, `mcp/server.mjs`, `scripts/e2e-real.mjs`, `scripts/fake-adb.mjs`, `src/main/bridge-audit.ts`, `src/main/bridge.ts`, `src/main/index.ts`, `src/main/services/adb.ts`, `src/main/services/artemis.ts`, `src/main/services/audit-runner.ts`, `src/main/services/manager.ts`, `src/main/services/update-check.ts`, `src/renderer/src/components/DeviceRail.tsx`.

This in-flight pass already addresses several items found during the audit: ARTEMIS default dir discovery, `mcp/server.mjs` personal path + stale-pid bridge detection + server version, MCP `backendCommand`/`outputDir` hardening, package/URL validation, `screenshot-image` 404 handling, exact renderer `file://` navigation, graceful quit waiting for mirror/bridge, cached update URL re-validation, ffmpeg path candidates, `.claude/` ignore, USB-authorization auto-select fix. They are **uncommitted, untested and undocumented** as of the snapshot, and typecheck + 159 tests still pass with them applied.

---

## Suggested order of work

1. Run `npm run e2e` in isolation (F2) so local tests stop touching a real phone; re-run all E2E.
2. Commit the hardening pass with tests + doc updates (F9), then rebuild, notarize and reinstall 0.3.1 from the clean commit (F1); verify `spctl` + `stapler`.
3. Fix `.mcp.json` (F3) and the docs' network/privacy section (F4).
4. Bump Node engines / silence audit CLI warning (F5); `npm audit fix` (F7); add lint + `npm audit` to CI.
5. Add bridge/manager tests and a coverage floor (F6); add Library retention/pagination (F8).
6. Merge/land PR #18 (v0.4.0) and prune stale branches; move film media out of the app repo if size matters.

---

## Round 2 — follow-up pass (2026-12-20, ~05:20–05:40)

### What Antigravity added — commit `4b40913` ("fix: harden MCP/ADB security, lifecycle, renderer perf and site scores")

28 files, +581/−98. Verified against the audit findings:

- **MCP / audit hardening (F9):** `spec.backendCommand` is disabled over the bridge unless the app runs with `PHONEEXPLORER_ALLOW_AUDIT_BACKEND=1`; `outputDir` is confined to temp/Artefacts; `phone_audit_run` is annotated as destructive; tests for both (`bridge-audit.test.ts`, `audit-runner.test.ts`, `adb.test.ts`).
- **ADB / audit input validation:** package names validated in `adb.launch` and audit `launch`; `open_url` validates the URL scheme.
- **MCP server (`mcp/server.mjs`):** reads its version from `package.json`; ignores bridge files whose `pid` is dead; `agent-desktop` path via `homedir()`; kills the proxied `agent-desktop` child on exit; tool-schema text updated for the new `outputDir` / `backendCommand` rules.
- **Main process:** exact `file://` navigation allow-list; graceful `before-quit` (awaits mirror + bridge close, 3 s cap); stops the mirror on window close; update-check URL re-validated from cache.
- **DeviceManager:** `hadOnlinePhone` auto-select fix; thumbnail cache (400 entries) + index write lock; unique `uiautomator` dump file with cleanup; ffmpeg binary discovery; dispose kills a running phone recording; ARTEMIS default dir discovery.
- **Renderer:** top-level error boundary; `useMemo` for the actions object; preview age timer only while previewing; DeviceRail copy.
- **Site:** OG/Twitter meta, JSON-LD, skip link, preload, robots/sitemap, stars.js tweaks.

### Follow-up fixes in this round

| Finding | Status | Change |
|---|---|---|
| F2 E2E isolation | **Fixed** | `PHONEEXPLORER_DISABLE_ADB=1` / `PHONEEXPLORER_DISABLE_IOS=1` honoured by `DeviceManager.refreshDevices`; set in `e2e.mjs`, `e2e-models.mjs`, `e2e-gestures.mjs`, `e2e-library.mjs`, `showcase.mjs`, `e2e-mcp.mjs`, `e2e-web-preview.mjs`; `e2e-real.mjs` disables only iOS. All six suites pass with the Galaxy S24+ attached. |
| F3 `.mcp.json` | **Fixed** | `command: "node"`, `args: ["${CLAUDE_PROJECT_DIR:-.}/mcp/server.mjs"]` — no personal paths; server starts from the repo root and lists 110 tools. |
| F4 Network docs | **Fixed** | README + ARCHITECTURE list the GitHub release check (≤ once per 6 h, notify-only, `PHONEEXPLORER_DISABLE_UPDATE_CHECK=1` to turn it off) and the optional local Ollama / Laya / ARTEMIS traffic. |
| F5 Node engines | **Fixed** | `engines.node >= 22.18`, README requirement updated; `npm run audit` passes `--disable-warning=MODULE_TYPELESS_PACKAGE_JSON`; the CLI quotes URLs and removes its `/sdcard` dump. |
| F6 Test coverage | **Improved** | 25 files / 177 tests (was 21 / 159): new `bridge.test.ts` (auth, 400/404/405/409/413/500 mapping, paging, file cleanup, constant-time compare), `mcp-tools.test.ts` (manifests, schemas, annotations, hardening docs), `scrcpy-mirror.test.ts`, Library paging + retention tests; `bridge-audit.test.ts` updated for canonical paths. |
| F7 npm advisories | **Improved** | `npm audit fix` (electron-builder 26.18.1) + `overrides.tar ^8.1.10`; remaining 12 moderate are dev-only electron-builder transitive advisories (npm's fix is a downgrade to 25.1.0). `npm audit --omit=dev` = 0. |
| F8 Library retention | **Fixed** | New `libraryRetentionDays` setting (Off / 30 d / 90 d / 1 y, default Off) with `pruneScreenshotLibrary()` (screenshots, recording frames, recordings, index); index no longer capped at 300; `listScreenshots({offset, limit, ids})` pages 120 by default (max 400) with a thumbnail cache; Library UI has "Load older screenshots"; MCP `phone_list_screenshots` accepts `limit` / `offset`. |
| F9 Hardening docs | **Fixed** | `docs/AUDIT.md` (bridge guardrails + retention) and `docs/MCP.md` (security bullets, bridge-file locations for macOS/Windows/Linux, verified-clients section replacing machine-specific notes, corrected tool counts 35 phone / +67 desktop). |
| P3 cross-platform | **Fixed** | `ios.ts` uses `path.delimiter`; `mcp/server.mjs` also looks in `%APPDATA%\PhoneExplorer` and `~/.config/PhoneExplorer`; `audit-library.ts` honours XDG `PICTURES_DIR` on Linux. |
| P3 bridge hardening | **Fixed** | Constant-time token compare (`timingSafeEqual`); `BridgeRequestError` with real 400/404/409/413 statuses; `getArtefactsFolder()` added to the `outputDir` allow-list; symlink-canonical containment check. |
| P3 Electron | **Fixed** | `electron-builder.yml` sets `NSAllowsArbitraryLoads=false` with `NSAllowsArbitraryLoadsInWebContent` + `NSAllowsLocalNetworking` (verified in the rebuilt Info.plist). |
| P3 Lint | **Added** | ESLint 10 flat config (`eslint.config.mjs`) with TypeScript + React hooks rules; `npm run lint` is clean and runs in CI. |
| P3 CI | **Fixed** | New `ci.yml`: Ubuntu unit job (typecheck, lint, test, build, `npm audit --omit=dev`); macOS E2E job builds once and runs the six suites directly; SVG validation fails if no SVG was generated. |
| P3 repo hygiene | **Partial** | `docs/MCP.md` machine-specific notes removed; stale `dist/` variants cleaned. Tracked media, stale local branches, star-gate and PR #18 are left as product/repo decisions. |

### Verification after the follow-up pass

| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run lint` | Pass (0 problems) |
| `npx vitest run` | Pass: 25 files, 177 tests |
| `npm run build` | Pass |
| `node scripts/e2e.mjs` with the real phone on USB | **Pass** (was failing; demo devices only) |
| `e2e-models` / `e2e-gestures` / `e2e-library` / `e2e-real` / `e2e-mcp` / `e2e-web-preview` | Pass (`MCP_E2E_OK tools=110`) |
| `npm run audit -- --list 1` | Pass, no Node warnings |
| MCP server from repo root (`.mcp.json` path) | Pass, 110 tools |
| README relative links | 0 broken |
| `npm audit --omit=dev` | 0 |
| `npm audit` | 12 moderate, dev-only (electron-builder transitive) |

### Still open after round 2

- **F1 release build:** rebuilt, notarized and reinstalled as v0.3.2 from a clean commit — see the release section below.
- **Product decisions left to the owner:** star gate still locks the README download at 100 stars with 1 star on the repo; PR #18 (v0.4.0) is unmerged; `site/web/assets/film.mp4` (20 MB) and other tracked media keep the repo at ~51 MB; six stale local branches remain.
- **Optional:** raise coverage for `manager.ts` orchestration paths and the renderer (no DOM test environment yet); add a Windows CI job when the Android path is exercised on Windows.

### Release build v0.3.2 (F1)

Built from clean commit `a36454f` on `fix/audit-hardening` with `npm run dist` and the App Store Connect API key in `~/.appstoreconnect/private_keys/AuthKey_SURKZA5LNZ.p8` (key id `SURKZA5LNZ`, team `3RUJZ24Y76`).

| Check | Result |
|---|---|
| `electron-builder` | 26.18.1, identity `Developer ID Application: Dan Semenescu (3RUJZ24Y76)`, hardened runtime |
| Notarization (app) | "notarization successful", ticketed in the app bundle |
| `spctl -a -vv PhoneExplorer.app` | **accepted**, `source=Notarized Developer ID` |
| `codesign --verify --deep --strict` | valid on disk, satisfies its Designated Requirement |
| `xcrun stapler validate PhoneExplorer.app` | valid |
| DMG `dist/PhoneExplorer-0.3.2-arm64.dmg` | signed with Developer ID, notarized (`Accepted`), stapled, `spctl -a -t open` **accepted** |
| `CFBundleShortVersionString` | `0.3.2` |
| `NSAppTransportSecurity` | `NSAllowsArbitraryLoads=false`, `NSAllowsArbitraryLoadsInWebContent=true`, `NSAllowsLocalNetworking=true` |
| `app.asar` | sha256 `1dd7aed3…dae0`; installed copy identical; bundled `mcp/package.json` = `0.3.2` |
| Installed `/Users/davidai/Applications/PhoneExplorer.app` | 0.3.2, launched, notarized |
| Live bridge from the installed app | `401` without token, `200` with token (`{"version":"0.3.2"}`), unknown POST → `404` |
| Packaged `--demo --screenshot` | renders correctly (demo lab, "BRIDGE ONLINE", SM-S926B detected) |
| Artifacts | DMG 127 MB (sha256 `7dbfd3c1…9389`), zip 122 MB (sha256 `ec6f6603…a301`) |

Notes:

- electron-builder notarizes and staples the `.app` but not the DMG; `scripts/notarize-dmg.sh` (`npm run notarize:dmg`, commit `04e8b1a`) signs, notarizes and staples the DMG with the same `APPLE_*` env vars for future releases.
- The old 0.3.1 install (built from the dirty tree) and the dirty 0.3.1 build are archived under `dist/archive/`; `dist/usb-local/rollback-030` (0.3.0, notarized) is kept as a rollback; the stale 0.2.0 `dist/mac-arm64` was replaced by the 0.3.2 build.
- The only commit after the build commit is `04e8b1a` (README, `scripts/notarize-dmg.sh`, a `notarize:dmg` npm script stripped from the packaged `package.json`), so the shipped code is exactly `a36454f`.

### Final status

All P1/P2 findings and the actionable P3 items are fixed and verified on the final tree (`npm run lint` clean, `npm run typecheck` clean, 25 test files / 177 tests, build, all six E2E suites + web preview with the real phone attached, audit CLI, MCP server, `npm audit --omit=dev` = 0, links, notarized app and DMG installed). Open items are product decisions only: the 100-star download gate (repo has 1 star), unmerged PR #18 (v0.4.0), tracked film media, and stale local branches.

### Round 3 — final verification (2026-12-20, 06:10, clean tree at `36cabdb`)

Re-ran every check from scratch on the committed tree; nothing changed since round 2.

| Check | Result |
|---|---|
| `git status` | clean, branch `fix/audit-hardening` at `36cabdb` |
| `npm run lint` | pass (0 problems) |
| `npm run typecheck` | pass |
| `npx vitest run` | pass: 25 files, 177 tests |
| `npm run build` | pass |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm audit` | 12 moderate, dev-only (unchanged, electron-builder transitive) |
| `e2e` | pass, `E2E_OK PhoneExplorer` (demo devices only, Galaxy S24+ attached) |
| `e2e-models` / `e2e-gestures` / `e2e-library` | pass |
| `e2e-real` | pass, `REAL_E2E_OK` |
| `e2e-mcp` | pass, `MCP_E2E_OK tools=110` |
| `e2e-web-preview` | pass, iPhone WebKit at 440 CSS pixels |
| `npm run audit -- --list 1` | pass, no warnings |
| `.mcp.json` | `node ${CLAUDE_PROJECT_DIR:-.}/mcp/server.mjs`, no personal paths |
| MCP server from repo root | `phoneexplorer 0.3.2`, 110 tools |
| Installed app `/Users/davidai/Applications/PhoneExplorer.app` | `0.3.2`, asar `1dd7aed3…dae0` matches build, `codesign` valid, `spctl` accepted (Notarized Developer ID), `stapler` valid, running |
| DMG `dist/PhoneExplorer-0.3.2-arm64.dmg` | `spctl -a -t open` accepted (Notarized Developer ID), `stapler` valid |
| Live bridge (installed app) | pid alive, `401` without token, `200` with token (`version 0.3.2`), unknown POST `404` |
| README relative links | 36 checked, 0 broken |
| CI + builder YAML | parse OK |

Conclusion: all fixable audit findings remain fixed and verified; only product decisions are open (100-star download gate, unmerged PR #18 / v0.4.0, tracked film media, stale local branches).
