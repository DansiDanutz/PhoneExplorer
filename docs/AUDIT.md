# App Auditing, CDP Bridge & Local Vision

PhoneExplorer combines **native Android control**, **Chrome DevTools Protocol (CDP) inspection**, **local vision grounding**, and **persistent Artefacts** so humans and coding agents can audit real apps and hand the exact evidence on to the next task.

```
┌──────────────────────────── 3-Tier Real-Device Audit ────────────────────────────┐
│                                                                                  │
│  Tier 0 · Accessibility + OCR   uiautomator XML / Tesseract targets              │
│  Tier 1 · Local Vision          Ollama vision (qwen3-vl / qwen2.5vl), dry-run    │
│  Tier 2 · ADB → CDP + ARTEMIS   @chrome_devtools_remote + optional ARTEMIS loop  │
│                                                                                  │
│  Output → Weighted 0–10 Scorecard · Library Screenshots · Handoff Artefact       │
└──────────────────────────────────────────────────────────────────────────────────┘
```

## 1. ADB → CDP Bridge (`src/main/services/cdp-bridge.ts`)

For Chrome tabs, installed WebAPKs (`SameTaskWebApkActivity`), Samsung Internet, and debuggable WebViews, PhoneExplorer discovers DevTools UNIX sockets from `/proc/net/unix`:

- `@chrome_devtools_remote`
- `@webview_devtools_remote_*`
- `@Terrace_devtools_remote`

It reserves an ephemeral loopback port on `127.0.0.1`, runs `adb forward tcp:<port> localabstract:<socket>`, attaches a `CdpSession` (`Runtime`, `Log`, `Network`, `Page`), collects telemetry, and removes the port forward cleanly in `close()` / `finally` — even if target lookup fails.

**Captured diagnostics:**
- `consoleErrors`, `consoleWarnings`, and uncaught `exceptions`
- `failedRequests` (HTTP `>= 400` or non-canceled `Network.loadingFailed`)
- `webSockets` lifecycle (`created`, handshake HTTP status, `closed`, frame errors)
- Viewport & DOM overflow metrics (`innerWidth`, `scrollWidth`, `clientWidth`, `horizontalOverflow`, `displayModeStandalone`)

**MCP tools:** `phone_cdp_targets`, `phone_cdp_inspect`.

## 2. Declarative Audit Runner (`src/main/services/audit-runner.ts`)

Describe a repeatable phone journey as JSON (see [`audits/example-pwa.audit.json`](../audits/example-pwa.audit.json)):

```bash
npm run audit -- audits/example-pwa.audit.json
```

Supported step actions: `launch`, `open_url` (including SPA `#/` hash navigation), `wait`, `tap_selector`, `tap_text` (Tier 0 XML bounds with CDP fallback), `swipe`, `assert_cdp`, `assert_ui`, and `screenshot`.

Every run computes a weighted **`0–10` Scorecard**:

| Component | Weight | What it measures |
|---|---|---|
| **UI Flow** | `40%` | Required step pass ratio |
| **CDP Health** | `25%` | Deductions for console errors, uncaught exceptions, failed HTTP requests, and WebSocket errors |
| **Layout Integrity** | `15%` | Zero horizontal viewport overflow across visited screens (`scrollWidth <= clientWidth + 1`) |
| **Backend Integrity** | `20%` | Optional JSON verification command (e.g., server / DB conservation check) |

**Bridge guardrails (CLI and MCP):**

- `npm run audit` needs Node 22.18+ because it imports the TypeScript engine directly. It
  quotes URLs passed to `adb shell` and removes its `/sdcard` UI dump after every run.
- Over MCP, `phone_audit_run` runs the in-app runtime. A `spec.backendCommand` (a command
  on the host) is disabled by default; set `PHONEEXPLORER_ALLOW_AUDIT_BACKEND=1` on the app
  to allow it. A spec that carries `backendCommand` without `skipBackend: true` is rejected
  while the flag is off.
- `outputDir` must resolve inside the system temp directory or the Library `Artefacts`
  folder; symlinks are canonicalized before the containment check.
- `launch` and `open_url` steps validate the package name (`[A-Za-z0-9_.]+`) and the URL
  scheme (http/https, or an SPA `#/` hash) before anything is sent to the phone.

## 3. Loop Until Highest Score (`runAuditLoop` / `--loop`)

Pass `--loop` (or `loop: { enabled: true }` in `phone_audit_run`) to re-run automatically until reaching the target score or plateauing:

```bash
npm run audit -- audits/example-pwa.audit.json --loop --target-score 10 --max-runs 5 --delay-ms 15000
```

- Stops immediately with `target_reached` when `overall >= targetScore && passed`.
- Continues while anomalies drain (`extractAnomalyMetricSum` tracks failing steps, CDP errors, overflows, and numeric backend anomaly counts).
- Stops with `plateau` after `plateauRuns` consecutive non-improving runs and always keeps the highest-scoring `run-XX/` capture set.

## 4. Library & Next-Task Artefact Handoff (`src/main/services/audit-library.ts`)

Every audit (unless `--no-library` / `saveToLibrary: false` is set) publishes its best run to PhoneExplorer's persistent store:

- **Screenshots Library (`~/Pictures/PhoneExplorer/<YYYY-MM-DD>/`):** PNGs with parsed dimensions, step status captions, and group tags prepended into `index.json` without removing existing captures.
- **Permanent Run Archive (`~/Pictures/PhoneExplorer/Artefacts/runs/<stamp>-<spec>/`):**
  - `artefact.json` (PhoneExplorer Artefacts v1 document)
  - `artefact.html` (standalone report with scorecard, loop table, findings, and full-page screenshots)
  - `audit-report.json` (raw steps, DOM metrics, CDP telemetry, backend output)
  - `handoff.json` (structured `nextTaskPrompt`, findings, and screenshot refs)
- **Same-Day Preservation:** Before updating `Artefacts/<YYYY-MM-DD>/` for the UI **Artefacts** tab, any unarchived previous same-day `artefact.json`+`artefact.html` is moved to `Artefacts/runs/archived-*`.
- **Retention:** Settings → Screenshot Library can delete screenshots, recording frames and recordings older than 30 days, 90 days or 1 year (off by default). `index.json` keeps every entry; the Library UI pages through captures 120 at a time.

**Retrieve stored handoffs from CLI or MCP:**

```bash
npm run audit -- --latest            # print latest Audit Handoff + nextTaskPrompt
npm run audit -- --latest "PWA"      # filter by spec name
npm run audit -- --list 10           # list recent stored audit runs
```

Over MCP, the next session can call `phone_audit_latest` or `phone_audit_list`.

## 5. Local Vision & Optional Google ARTEMIS

- **Local Vision Grounding (`phone_ui_ground`):** Uses a local Ollama vision model (`qwen3-vl` / `qwen2.5vl`) to locate buttons or controls on WebView, canvas, Flutter, or Unity screens. Runs **dry-run by default** (`execute: false`), enforces `minConfidence` (`0.45`) and `allowDestructive` checks, and returns a cropped target preview.
- **Google ARTEMIS (`phone_artemis_status`, `phone_artemis_run`, `phone_artemis_stop`, `phone_artemis_session`):** Optional autonomous daemon + on-device Accessibility Helper bridge for multi-screen exploratory QA tasks.
