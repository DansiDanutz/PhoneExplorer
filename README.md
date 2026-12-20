<div align="center">

# PhoneExplorer

**Your phone, on your Mac. Live, at 60 fps, with a mouse and keyboard.**

[![CI](https://github.com/DansiDanutz/PhoneExplorer/actions/workflows/ci.yml/badge.svg)](https://github.com/DansiDanutz/PhoneExplorer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-black)
![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-agent%20ready-d8ff63)
[![GitHub stars](https://img.shields.io/github/stars/DansiDanutz/PhoneExplorer?style=flat&color=d8ff63&label=stars)](https://github.com/DansiDanutz/PhoneExplorer/stargazers)

<a href="docs/media/demo.mp4"><img src="docs/media/demo.gif" alt="30-second demo: the live phone mirror, typing on the phone from the Mac, then Desktop mode showing a 1920×1080 desktop from the phone" width="860"></a>

<sub>30-second demo, recorded on a Galaxy S24+ over USB. <a href="docs/media/demo.mp4">Watch the full-quality MP4</a>.</sub>

<!-- download:start -->
<a href="https://github.com/DansiDanutz/PhoneExplorer/releases/latest"><img src="docs/media/download-mac.svg" width="240" height="48" alt="Download for Mac"></a>

<sub>Signed and notarized by Apple: open the DMG and drag PhoneExplorer to Applications, or install via Homebrew.</sub>
<!-- download:end -->

**Website:** [phoneexplorerapp.vercel.app](https://phoneexplorerapp.vercel.app) · **Showcase:** [PhoneExplorer on Claude](https://claude.ai/artifact/5T8SgL8AmZ9VeZnUoHcoFy)

</div>

PhoneExplorer puts an Android phone or iPhone on your desktop: a live 60 fps mirror you
can click, scroll and type into, a 1920×1080 **Desktop mode** that turns the phone into a
computer, the real Google Play / App Store listing, one place to install, and tools that
let an AI agent test apps on the phone. It is built with Electron, TypeScript and React,
and it talks to phones through the open-source tools the platform already has: `adb`,
scrcpy, `libimobiledevice` and `idb`.

## The film

[![The PhoneExplorer film: take an app apart, build your own, ship it](docs/media/film-poster.jpg)](https://phoneexplorerapp.vercel.app/#film)

**[Watch the film (3 min 13 s, sound on)](https://phoneexplorerapp.vercel.app/#film)** or [download the MP4](https://phoneexplorerapp.vercel.app/assets/film.mp4).
It follows one real night on a Galaxy S24+: map GrokBot's screens without its source code,
build Pocketpals from what we learned, catch a failing test, fix it and score the app 10/10
with `phone_audit_run`. Then every feature gets its own chapter: the live mirror and desktop
mode, screenshots, recording into a Library and an Artefact, the MCP tools, screen maps,
audits, and installing apps or trying the demo lab with no phone at all. Every number on
screen comes from that session, and the Mac footage is PhoneExplorer 0.3.0 itself. Private
chats, the device serial and the status bar are blurred or masked. The film is made with
[HyperFrames](https://hyperframes.heygen.com).

## Highlights

| | |
| --- | --- |
| **Live mirror**<br>scrcpy H.264 video decoded on the Mac's GPU with WebCodecs. Measured 58 fps on the phone screen, first frame in under a second. Click, drag, scroll and type straight into the phone. | ![Live mirror of an Android phone at 60 fps](docs/screenshots/live-mirror.png) |
| **Desktop mode**<br>A second 1920×1080 display on the phone with a desktop launcher, windows, hover and right-click menus. Use the phone like a computer, full-window on your Mac. | ![Desktop mode showing a GitHub page on the phone's desktop](docs/screenshots/desktop-mode.png) |
| **Agent automation & Safety Guard** | Click targets with `@refs`, Ollama `qwen3.5:4b` vision grounding + BYOK, monetary & duplicate idempotency guard (`confirmMoney`), multi-phone `deviceId` routing, Cross-Platform Parity Audits (`phone_audit_parity`), and Tailscale Streamable HTTP `/mcp`. | ![PhoneExplorer with Google Play and the Discover panel](docs/screenshots/home.png) |
| **App auditing, CDP & Local Vision**<br>Forward Android Chrome / WebAPK DevTools over ADB, run declarative flows with `--loop` until `10/10`, score console/network/WebSocket/overflow health, locate canvas controls with local Ollama vision, and save next-task handoff Artefacts straight to Library. | ![Artefacts tab with a document an agent created](docs/screenshots/artefacts-agent.webp) |

Read more: [Live mirror and desktop mode](docs/MIRROR.md) · [iPhone Next Level (ESP32, BLE HID, AirPlay)](docs/IPHONE_NEXT_LEVEL.md) · [Agent automation](docs/AUTOMATION.md) · [App auditing, CDP & Vision](docs/AUDIT.md) · [MCP & Tailscale Remote](docs/MCP.md) · [Clean-Room Notice](NOTICE)

> **The store stays on the phone.** PhoneExplorer deep-links the real listing and watches
> the device's package list. It never asks for an Apple ID or Google password, never
> scrapes a store, and never installs an App Store app behind your back.

---

## Everything it does

| See and control | Apps | Capture |
| --- | --- | --- |
| **Live mirror**: scrcpy H.264 on the Mac's GPU, 58 fps | **Discover**: search a catalog, open the real store listing | **Screenshots**: ⌘S into a dated Library |
| **Desktop mode**: a 1920×1080 second display | **Install detection**: Get flips to Open | **Recording**: video plus a screenshot every 2 s |
| **Touch**: tap, drag, scroll, long-press, pinch, Back, Home | **Installed**: every app on the device, one click to launch | **Artefacts**: documents from recordings or picked shots |
| **Keyboard and clipboard**: type, paste, copy back | **Sideload**: `.apk` over adb, signed `.ipa` on iPhone | **Auto walkthrough**: taps through GGPoker while recording |
| **Control pill and focus mode** | **Activity**: a timestamped log of every command | |

| Agents | No phone needed | Your accounts stay yours |
| --- | --- | --- |
| **MCP server** for Claude Code, Codex and any MCP client | **Demo lab**: a simulated Pixel and iPhone with a working store | **The store stays on the phone**: no Apple ID or Google password |
| **Snapshot** the screen as refs like `@e12 Button "×"` | **Phone models**: 18 built-in profiles plus your own | **Local bridge**: token-protected, on your Mac |
| **Tap, wait, assert** by text, ref or id, with OCR fallback | **[iPhone web preview](#iphone-web-preview)**: your site in WebKit, 54 iPhone profiles | **Open source**: MIT |
| **ADB → CDP diagnostics** for Chrome, WebAPKs and WebViews | **Themes**: three stage presets | |
| **Declarative audits**: loop-to-10 scorecard + Library handoff | | |
| **Flows & Vision**: 60-step Maestro flows, Ollama vision + optional ARTEMIS | | |
| **Mac automation**: 67 `desktop_*` tools on the same connection | | |

## Why

Installing and previewing a mobile app usually means picking the phone up, unlocking it,
finding the store, tapping through, then putting it down again. That loop is small but
constant. PhoneExplorer keeps it on the desktop:

1. **Connect** an Android phone over USB/Wi-Fi, or an iPhone over USB.
2. **Mirror** the screen next to your editor.
3. **Open** the real Play Store / App Store listing from the Discover panel.
4. **Install** on the phone (the store owns the download).
5. **Launch** it from PhoneExplorer and look at it in the mirror.

Stage 01 is deliberately honest about what it automates. Android is fully wired. iPhone
support is real but depends on the open-source iOS bridge; installing from the App Store
is always a user action. No phone? A complete interactive demo phone runs locally.

---

## What works

| Capability | Android | iPhone |
| --- | --- | --- |
| Device discovery | `adb devices`, USB + Wi-Fi | `libimobiledevice`, `idb`, or ESP32-S3 (`7202`) |
| Live mirror | scrcpy H.264 + WebCodecs (~60 fps, zero-copy agent snapshot) | ESP32-S3 AirPlay H.264 (`7201`) or external `uxplay` + WebCodecs |
| Desktop mode | 1920×1080 virtual display with the desktop launcher | — |
| Mac keyboard and clipboard | UHID keyboard, paste, copy back (scrcpy session) | ESP32-S3 HID or macOS CoreBluetooth BLE HID (`phoneexplorer-ble-hid`) |
| Agent automation (MCP) | snapshot, OCR, Local Vision (`qwen3.5:4b`), safety guard, flows, parity audit | snapshot + OCR, Local Vision (`qwen3.5:4b`), safety guard, parity audit (`phone_audit_parity`) |
| Touch control | UHID virtual touchscreen + scrcpy multi-touch, pinch, Back/Home | ESP32-S3 HID, macOS BLE HID + AssistiveTouch calibration, or USB `idb` |
| Screenshots | Zero-copy WebCodecs frame or `adb`, Library tab | Zero-copy AirPlay frame or `idevicescreenshot`/`idb`, Library tab |
| Remote access & plugins | Stdio MCP + Tailscale Serve HTTPS `POST /mcp`, `.claude-plugin/`, `SKILL.md` | Stdio MCP + Tailscale Serve HTTPS `POST /mcp`, `.claude-plugin/`, `SKILL.md` |
| Multi-touch | UHID / scrcpy control channel (Android 5+) | hardware HID tap/drag + single touch via `idb` |
| Store deep link | `market://details`, `market://search` | `itms-apps://` via `idb open-url` |
| Install detection | watches `pm list packages` | watches `idb list-apps` |
| Launch app | `monkey` / `am start` | `idb launch` or `devicectl` |
| Sideload | `adb install -r` (`.apk`) | `ideviceinstaller` / `devicectl` (signed `.ipa`) |
| Demo phone | fully simulated Pixel | fully simulated iPhone |

**Live video on Android.** Press **Live** above the phone for the scrcpy video mirror, or
**Desktop** for a computer-sized screen. Both stream H.264 over one open scrcpy session,
decoded by WebCodecs and drawn with WebGL; touch, keys and clipboard share that session.
When no live session is running, the stage falls back to the screenshot preview
(`adb exec-out screencap`, 1–10 fps), which is also what the demo phones and iPhone use.
See [docs/MIRROR.md](docs/MIRROR.md) for modes, measured frame rates and the input map.

### Agent automation

An agent connected over MCP can work the phone like a tester: `phone_snapshot` lists what
is on screen as short refs (`@e7 "Viber" [tap]`), `phone_tap_on` taps by text, ref or
resource id, and `phone_run_flow` replays a whole journey and stops at the first failure
with the screen's elements and a screenshot as evidence. The same connection can take
screenshots (`phone_screenshot`), record the phone (`phone_record_start` / `phone_record_stop`)
and build an Artefacts document from any Library screenshots (`phone_create_artefact`).

```json
[
  { "launchApp": "com.android.settings" },
  { "scrollUntilVisible": "About phone", "direction": "down" },
  { "tapOn": "About phone" },
  { "assertVisible": "Model" },
  { "screenshot": "About phone" }
]
```

The ideas come from [mobile-mcp](https://github.com/mobile-next/mobile-mcp),
[agent-device](https://github.com/callstack/agent-device) and
[Maestro](https://github.com/mobile-dev-inc/Maestro); an OCR fallback covers games and
canvases the UI tree cannot see. Details: [docs/AUTOMATION.md](docs/AUTOMATION.md).

### App auditing, CDP diagnostics & loop-to-10

Run repeatable real-device audits from the CLI (`npm run audit`) or MCP (`phone_audit_run`).
PhoneExplorer bridges Android Chrome / WebAPK DevTools sockets over ephemeral ADB port
forwarding (zero leftover forwards), checks console errors, JS exceptions, failed HTTP
requests, WebSocket health, and horizontal overflow, and scores the run from `0` to `10`.

```bash
npm run audit -- audits/example-pwa.audit.json --loop --target-score 10
npm run audit -- --latest
```

Every run archives prior same-day documents safely, saves the screenshots to **Library**,
and writes a `handoff.json` + HTML Artefact (`phone_audit_latest`) so the next task
inherits the scorecard, open findings, and visual proof. See
[docs/AUDIT.md](docs/AUDIT.md) for the full spec, Local Vision (`phone_ui_ground`), and
optional ARTEMIS runner.

### The demo lab

Both demo devices are interactive end to end. Tapping **Get** inside the simulated store
runs a real install animation, adds the icon to the home screen, flips the button to
**Open**, and launches a scene built for that app. This makes the app usable immediately
and gives the automated tests a hardware-free target.

The two demo tabs are hardware profiles, not hard-coded names. Search 18 built-in
Pixel/Galaxy/OnePlus/Xiaomi/Nothing and iPhone profiles, add a custom phone with its own
resolution and frame colour, and choose a default Android and a default iPhone. The
selection is persisted and used whenever the demo lab starts.

Every visible home tile, dock icon and the search bar is a hit target. Camera, Photos,
Clock, Weather, Calendar, Settings, Phone, Messages, Browser and Music open a built-in
demo screen with a Back button instead of being dead artwork.

| Phone models | Built-in app |
| --- | --- |
| ![Phone models sheet with built-in and custom profiles](docs/screenshots/models.png) | ![Camera built-in demo app](docs/screenshots/builtin-app.png) |

| | |
| --- | --- |
| ![Google Play inside the demo phone](docs/screenshots/store.png) | ![Spotify launched on the demo phone](docs/screenshots/spotify.png) |
| ![iPhone App Store on the demo phone](docs/screenshots/iphone-store.png) | ![WhatsApp chat on the demo phone](docs/screenshots/iphone-chat.png) |

---

## Quick start

Requirements: **Node 22.18+**, **macOS 13+** (primary target), or Windows/Linux for the
Android path. A phone is optional.

```bash
git clone https://github.com/DansiDanutz/PhoneExplorer.git
cd PhoneExplorer
npm install
npm run dev
```

The app opens with the **demo lab** selected if no phone is attached.

### Android

1. On the phone, open **Settings → About phone** and tap **Build number** seven times.
2. Open **Developer options** and enable **USB debugging**.
3. Plug in the phone and tap **Allow** on the debugging prompt.
4. Install the platform tools if needed:

   ```bash
   brew install android-platform-tools
   ```

5. Press **Scan again** (or ⌘R). The phone appears under **Devices**.

For wireless debugging, Android 11+ shows an `IP:port` in **Developer options → Wireless
debugging**. Pair once on the phone, then enter the address in **Connect a phone**. For
older devices, `adb tcpip 5555` on a USB connection works.

### iPhone

PhoneExplorer supports both **USB (`libimobiledevice` + `idb` / `devicectl`)** and **Wireless Next-Level control (ESP32-S3 + macOS BLE HID + optional external AirPlay)**:

- **Wireless HID + 60 fps AirPlay ([docs/IPHONE_NEXT_LEVEL.md](docs/IPHONE_NEXT_LEVEL.md)):**
  - Build the clean-room Swift CoreBluetooth helper once on macOS: `npm run build:macos-helper`, then enable **BLE HID** inside **Connect a phone**.
  - Or enter an **ESP32-S3** host (`7201` H.264 + `7202` TCP HID, Wire Protocol v1 interop honoring [`onehumanbeing/esp32-iphone-agent`](https://github.com/onehumanbeing/esp32-iphone-agent) MIT) in **Connect a phone**.
  - Optionally install `brew install uxplay` (external subprocess; zero GPL linked) for wireless AirPlay video without hardware.
- **USB metadata, app install & launch:**

```bash
brew install libimobiledevice
brew tap facebook/fb
brew install idb-companion
pipx install fb-idb
```

Plug in the iPhone, unlock it, and tap **Trust This Computer**. Then press **Scan again**.

- `libimobiledevice` handles USB discovery, screenshots and IPA install detection.
- Both `idb` and Xcode `devicectl` can launch apps. USB single touch and `itms-apps://` links require `idb`.
- If no bridge is available, the store panel falls back to a **QR code** you can scan with the phone camera.

App Store installs cannot be automated: the App Store's download confirmation is a user
action. PhoneExplorer opens the listing and detects the install when it lands.

---

## Using it

- **Discover** searches the curated catalog and deep-links the real store. Press **↵** to
  send the query to the phone's store.
- **Get** opens the listing on the phone (demo: installs locally). When the package
  appears, the button flips to **Open**.
- **Installed** lists apps read from the device, including system apps matched to the
  catalog. Click any icon to launch it.
- **Activity** is a timestamped log of every bridge command, launch and install event.
- **Click the mirror** to tap; **drag** to swipe. **Wheel** or **↑/↓** scrolls, **←/→**
  swipes, **hold** long-presses, **right-click** is Back and **middle-click** is Home.
  Mouse Back/Forward buttons also send Back/Home. If scrolling feels backwards, turn on
  **Reverse scroll** in Settings.
- **GGPoker / PlayGG** is in the catalog as an 18+ app. Its Get button opens the official
  Google Play listing `com.nsus.poker.prodggpcom` or App Store ID `1504833971`. The poker
  table visible in demo mode is a simulated preview, not the real app.
- **App understanding** opens **Artefacts** (⌘5), or use the red **Record** pill directly
  under the neon Screenshots button on the phone margin. **Record an artefact** starts a native
  Android `screenrecord` session and also captures a full-resolution phone screenshot every two
  seconds. The Record pill opens two modes: **Auto walkthrough** (PhoneExplorer taps GGPoker's
  Lobby → Tournaments → Casino while recording) and **Manual recording** (you move through the
  phone; PhoneExplorer never taps). When you stop, ffmpeg extracts scene/key frames, Tesseract
  labels the distinct screens, and the result is saved as phone screenshots in **Library** plus
  a Pages-style document in Artefacts. A **Stop recording** control is always available. Auto
  walkthrough only starts when GGPoker is the focused phone app. On the Artefacts tab,
  **Create from screenshots** opens the Library picker: select any screenshots and build a
  document without recording. Artefacts are saved under
  `~/Pictures/PhoneExplorer/Artefacts/<date>`. The source MP4 is kept under
  `~/Pictures/PhoneExplorer/Recordings`. This requires Android `screenrecord`, `ffmpeg`, and
  Tesseract; the previous automatic tap explorer is no longer shipped. Both recording modes and
  the screenshot picker save into the current date folder.
- **Screenshot** with the camera button on the phone’s right margin, or **⌘S**. Every capture
  lands in **Library** (⌘4), where you can preview, reveal and delete it. Captures are grouped
  in a folder named with the current date, e.g. `~/Pictures/PhoneExplorer/2026-11-17`.
- **Ctrl/⌘ + wheel** or the zoom buttons send a two-finger **pinch** on Android through the
  scrcpy control channel. On Android, tap, drag, scroll, long-press, Back and Home always
  use adb, so basic control does not depend on scrcpy starting.
- The pill below the phone has Back, Home, Recents, volume, power, pinch zoom, keyboard
  input and a gesture guide.
- **Focus mode** hides both rails; **Esc** returns.

![Gesture guide explaining tap, drag, scroll, pinch and hold](docs/screenshots/gestures.png)

![Screenshot Library with a captured demo screen](docs/screenshots/library.png)

![Artefacts document with captured workspace pages](docs/screenshots/artefacts.png)

[Open the Artefacts page reader](docs/screenshots/artefact-page.png)

Other screens: [app detail](docs/screenshots/app-detail.png) ·
[installed apps](docs/screenshots/installed.png) ·
[connection setup](docs/screenshots/connect.png) ·
[settings](docs/screenshots/settings.png) ·
[app sheet](docs/screenshots/app-sheet.png) ·
[QR handoff](docs/screenshots/qr.png) ·
[focus mode](docs/screenshots/focus.png).

### iPhone web preview

In **Connect a phone → iPhone web preview**, choose your iPhone model, enter an HTTP(S) URL and select
**Preview**. Each window uses an isolated WebKit session with the selected model’s
viewport and touch settings. No connected device or Xcode is needed. This tests
mobile web content, not Safari's address bar, native fullscreen or installed iOS apps.
Install the matching WebKit engine from the source checkout once per version:

    node node_modules/playwright-core/cli.js install webkit

---

## How it works

```
┌──────────────────────────── Electron main ────────────────────────────┐
│ DeviceManager                                                        │
│  ├─ AdbClient          → adb: devices, getprop, screencap, input, …   │
│  ├─ IosBridge          → idb / libimobiledevice / devicectl           │
│  ├─ scrcpy mirror      → H.264 video + input over one session         │
│  ├─ PhoneAutomation    → snapshot, selectors, waits, flows (MCP)      │
│  ├─ Audit + CDP        → ADB DevTools, loop-to-10, Library handoff    │
│  ├─ Vision & ARTEMIS   → local Ollama grounding + optional task agent │
│  ├─ DemoDevice ×2      → deterministic SVG phone screens              │
│  ├─ install watcher    → pm list packages / idb list-apps             │
│  └─ preview engine     → PNG → nativeImage → JPEG → IPC               │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ contextBridge + typed IPC
┌───────────────────────────────▼───────────────────────────────────────┐
│ React renderer                                                       │
│  Device rail · phone stage · Discover / Installed / Activity         │
└───────────────────────────────────────────────────────────────────────┘
```

The phone is always the source of truth. The desktop is an orchestrator: it asks for a
screenshot, sends an input event, opens a URL, and reads the package list. It does not
proxy the store or hold credentials.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Open-source survey and design rationale: [docs/RESEARCH.md](docs/RESEARCH.md).

### Security posture

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
- A single typed preload bridge; no Node APIs in the renderer.
- CSP allows local scripts, data images and the dev server only.
- External navigation is denied and handed to the system browser.
- No telemetry, no accounts, no network services of our own. Everything is local.
- The only outbound requests are the store pages you explicitly open, the optional links
  in Settings, and a notify-only update check: once per launch (cached for 6 h) the
  packaged app asks `api.github.com` for the latest GitHub release. It never downloads or
  installs anything; set `PHONEEXPLORER_DISABLE_UPDATE_CHECK=1` to turn it off.
- Local services are contacted only when you use the features that need them: Ollama
  (`127.0.0.1:11434`) for vision grounding, Laya (`127.0.0.1:31419`) for app choices and
  an ARTEMIS daemon (`127.0.0.1:8000`) when running ARTEMIS tasks.

---

## MCP bridge

PhoneExplorer can be driven from Codex, Claude Code, DeepSeek or any MCP client
through the local authenticated bridge and companion server. Start the app, then
point the harness at `mcp/server.mjs`. See [docs/MCP.md](docs/MCP.md) for the
three harness configs, the phone tools, proxied `desktop_*` tools and the security model.

## Development

```bash
npm run dev         # electron-vite dev server + Electron
npm run build       # build main, preload and renderer
npm run typecheck   # strict TS across all three targets
npm run lint        # ESLint (TypeScript, React hooks, MCP/scripts)
npm test            # unit + scene rendering tests
npm run e2e          # Playwright: demo install → open → iPhone → settings
npm run e2e:models   # model search, custom profile, defaults, delete
npm run e2e:gestures # guide, right-click Back, scroll/pinch fallbacks
npm run e2e:library  # screenshot button, Library preview, delete, native-resolution PNG
npm run e2e:phone-artefacts # device-only recording test (real Android, ffmpeg, Tesseract)
npm run e2e:real     # Playwright + a fake adb: discovery, mirror, install, gestures, launch
npm run e2e:mcp      # MCP bridge: auth, phone tools, flow validation
npm run audit -- audits/example-pwa.audit.json   # real Android + CDP audit runner
npm run audit -- --latest                        # inspect latest saved Library handoff
npm run smoke:automation # device-only: snapshot, tap, flow on a real Android phone
npm run showcase     # regenerate docs/showcase screenshots
npm run icon        # rebuild build/icon.png + icon.icns
npm run dist        # electron-builder: dmg + zip (macOS)
npm run notarize:dmg # sign + notarize + staple the built DMG (same APPLE_* env)
```

Mac builds use the hardened runtime and are notarized when an App Store Connect API key
is in the environment: `APPLE_API_KEY` (path to the `.p8`), `APPLE_API_KEY_ID` and
`APPLE_API_ISSUER`. Without them the app is signed but not notarized. electron-builder
notarizes and staples the `.app`; run `npm run notarize:dmg` afterwards to sign, notarize
and staple the DMG itself, so `spctl` also accepts the download.

### Testing strategy

- **Unit / scene tests** render every demo screen (home, store, detail and all 15 app
  scenes on both platforms) and assert well-formed output. The SVG files are also checked
  with `xmllint` in development.
- **Demo E2E** drives the real renderer with Playwright: connect, store, install, open,
  iPhone switch, app sheet, QR, focus mode, settings and connect sheet.
- **Device isolation:** the demo E2E suites set `PHONEEXPLORER_DISABLE_ADB=1` and
  `PHONEEXPLORER_DISABLE_IOS=1`, so a USB phone can stay plugged in while they run.
- **Model E2E** searches the catalog, switches hardware, creates a custom model, sets both
  platform defaults, verifies persistence and deletes the custom profile.
- **Gesture E2E** checks the guide, right-click Back, wheel-scroll, pinch fallback and
  long-press on the demo.
- **Library E2E** captures a phone-margin screenshot, checks the native 402×874 PNG, opens
  it in the Library viewer and deletes it from disk and the panel.
- **Phone Artefacts E2E** is device-only: it starts a recording, moves the phone through a
  short sequence, stops, and verifies that phone screenshots land in Library and the Pages
  document is generated. It requires Android `screenrecord`, ffmpeg and Tesseract. CI skips it
  because no phone is attached.
- **Real-path E2E** points the app at `scripts/fake-adb.mjs`, a tiny adb stand-in that
  implements device discovery, screenshots, package lists, input and store deep links.
  It proves the Android pipeline without hardware: frame capture, install detection via
  `pm list packages`, `monkey` launch, `market://` links, wheel scroll, long-press,
  right/middle-click Back/Home, and the multi-touch-unavailable fallback.

> The E2E scripts launch Electron with `--no-sandbox` because they run inside a CI/agent
> sandbox. The shipped app keeps Chromium's sandbox on.

### Project layout

```
src/
  main/
    index.ts                 Electron lifecycle, window, IPC, screenshot harness
    services/
      manager.ts             state, device orchestration, preview + install watchers
      adb.ts                 adb wrapper + parsers
      ios.ts                 idb / libimobiledevice / devicectl bridge
      scrcpy-control.ts      control-only scrcpy session (multi-touch, pinch, scroll)
      scrcpy-mirror.ts       live video session (phone screen or 1920×1080 desktop)
      mirror-input.ts        mouse, wheel, keyboard and clipboard over scrcpy
      automation/            snapshot refs, selectors, waits and flows for agents
      cdp-bridge.ts          ADB → Chrome/WebView/WebAPK DevTools diagnostics
      audit-runner.ts        declarative audit runner, 0-10 scorecard & loop-to-10
      audit-library.ts       Library + Artefacts persistence & next-task handoff
      vision-grounder.ts     local Ollama vision pixel grounding
      artemis.ts · artemis-helper.ts   optional Google ARTEMIS daemon + helper
    bridge.ts · bridge-automation.ts · bridge-audit.ts   token-authenticated MCP bridge
      demo.ts                interactive simulated phones (SVG scene engine)
  preload/index.ts           contextBridge API
  renderer/                  React UI (no UI framework, hand-built design system)
    components/LiveMirror.tsx live and desktop mirror, input, full-window mode
    hooks/useMirrorStream.ts WebCodecs decoder and WebGL canvas
    components/Library.tsx   screenshot gallery, preview, reveal and delete
    components/Artefacts.tsx Pages-style walkthrough document
  shared/                    types, app catalog, phone models, store links, marks
vendor/
  scrcpy-server              unmodified scrcpy 3.3.3 control server (Apache-2.0)
scripts/
  e2e.mjs · e2e-real.mjs · e2e-models.mjs · e2e-gestures.mjs · e2e-library.mjs · e2e-mcp.mjs
  smoke-automation-real.mjs
  fake-adb.mjs · showcase.mjs · contact-sheet.mjs · make-icon.mjs · fixture-screen.mjs
mcp/                         MCP companion server for Claude Code, Codex and others
docs/                        architecture, mirror, automation, MCP, screenshots, demo media
```

---

## Limitations

- **Live video is Android-only.** The iPhone and the demo phones still use the screenshot
  preview (up to 10 fps).
- **Desktop mode needs a phone with a desktop launcher** (for example Samsung DeX). Other
  phones show a plain second display.
- **Pinch is Android-only.** It needs the scrcpy control channel; the iPhone bridge injects
  single touch, and WebDriverAgent-based pinch is future work.
- **Demo gestures are simulated.** Swipe/wheel turn home pages or scroll the store; pinch
  zooms the mirrored demo. App-level pinch needs a real Android phone.
- **The scrcpy pinch path is not hardware-tested here.** It is implemented against
  scrcpy 3.3.3; single-touch input does not depend on it and always uses adb.
- **Phone models are demo profiles.** They set name, OS, resolution and frame colour for
  the simulated device; they do not emulate a different OS or app runtime.
- **No audio.** scrcpy audio forwarding is not wired yet.
- **iPhone live capture** uses the same screenshot loop. A native CoreMediaIO/AVFoundation
  helper (the path QuickTime uses) is the next step; macOS 15's iPhone Mirroring has no
  public embedding API.
- **App Store installs are user-driven.** Deep-linking works; silent installs do not, by
  platform design. The QR fallback covers phones where idb cannot open URLs.
- **Notion, Slack and store metadata** in the catalog are illustrative. IDs can change;
  the real listing is always the phone's.
- The Android live mirror, desktop mode and automation were tested on a Galaxy S24+.
  The iPhone bridge was validated against its command contract, not hardware. See
  [docs/RESEARCH.md](docs/RESEARCH.md) for the support matrix and how to contribute
  real-device logs.
- Windows/Linux packaging is configured but macOS is the tested target.

---

## Open-source ideas we started from

PhoneExplorer would not exist without these projects. The full survey — what we borrowed,
what we deliberately did not, and licenses — is in [docs/RESEARCH.md](docs/RESEARCH.md).

- [scrcpy](https://github.com/Genymobile/scrcpy) — the reference Android mirroring tool.
- [Escrcpy](https://github.com/viarotel-org/escrcpy) — an Electron GUI over scrcpy; the
  clearest prior art for this product shape.
- [QtScrcpy](https://github.com/barry-ran/QtScrcpy) — cross-platform GUI and key-mapping.
- [@yume-chan/scrcpy](https://github.com/yume-chan/scrcpy) — TypeScript scrcpy protocol
  and the WebCodecs decoder behind the live mirror. The vendored `scrcpy-server` is
  unmodified scrcpy 3.3.3 (Apache-2.0).
- [mobile-mcp](https://github.com/mobile-next/mobile-mcp),
  [agent-device](https://github.com/callstack/agent-device) and
  [Maestro](https://github.com/mobile-dev-inc/Maestro) — the agent automation model.
- [libimobiledevice](https://libimobiledevice.org) and [idb](https://github.com/facebook/idb)
  — the iPhone bridge.
- [electron-vite](https://electron-vite.org) and
  [electron-builder](https://www.electron.build) — build and packaging.
- [Playwright](https://playwright.dev) — renderer and Electron E2E.

App icons in the UI and demo are original geometric monograms, not third-party artwork.

---

## License

MIT © 2026 DansiDanutz. See [LICENSE](LICENSE).
