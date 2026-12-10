# Agent automation

PhoneExplorer lets an AI agent drive a phone the way a tester would: read what
is on screen, act on elements by name, wait, assert and replay whole journeys.
The design borrows the best ideas of three open-source projects and runs them
through PhoneExplorer's existing token-authenticated bridge. No extra on-device
agent or Java runtime is needed.

| Idea | Borrowed from | PhoneExplorer tool |
|---|---|---|
| Accessibility snapshot with short refs (`@e3`) | [agent-device](https://github.com/callstack/agent-device) | `phone_snapshot`, `phone_tap_on {"ref":"@e3"}` |
| List elements on screen instead of guessing pixels | [mobile-mcp](https://github.com/mobile-next/mobile-mcp) | `phone_snapshot` |
| Selector taps, waits, assertions, `scrollUntilVisible`, flows | [Maestro](https://github.com/mobile-dev-inc/Maestro) | `phone_tap_on`, `phone_wait_for`, `phone_assert`, `phone_run_flow` |

PhoneExplorer adds two things on top: an **OCR fallback** (tesseract) for text
that the UI tree hides (games, Unity/Flutter canvases, some WebViews), and
**evidence**: a failed flow returns the screen's elements and a Library
screenshot you can drop into an Artefact.

For WebView / Chrome WebAPK DevTools diagnostics, looped `0–10` audits with next-task Library handoffs, and local Ollama vision grounding, see [AUDIT.md](AUDIT.md).

## Agent loop

1. `phone_snapshot`: one line per element, e.g.
   `@e7 FrameLayout "Viber" id=com.sec.android.app.launcher:id/icon_container [tap] @(0.869,0.123)`
2. `phone_tap_on` with `"@e7"`, `"Viber"` or `{"id":"icon_container","index":2}`.
3. `phone_wait_for` / `phone_assert` to confirm the result.
4. `phone_view` when you need to see the pixels. It returns a small JPEG and is not saved.

Refs belong to the latest snapshot: after the screen changes, snapshot again.

## Selectors

A string is visible text (case-insensitive, exact matches first, then
substring) or a ref when it looks like `@e12`. An object can combine:

```json
{ "text": "Sign in", "id": "login_button", "role": "Button", "index": 0 }
```

`id` matches an Android resource id or its suffix after `:id/`. OCR fallback
runs only for `text` selectors, and only when the UI tree is unavailable or
nearly empty, so native screens stay fast.

## Flows

`phone_run_flow` runs up to 60 steps in one call and stops at the first
failure. Each step has exactly one command; add `"optional": true` to keep
going when it fails (permission dialogs, onboarding).

```json
[
  { "launchApp": "com.android.settings" },
  { "scrollUntilVisible": "About phone", "direction": "down", "maxSwipes": 12 },
  { "tapOn": "About phone" },
  { "assertVisible": "Model" },
  { "screenshot": "About phone" },
  { "tapOn": "Allow", "optional": true },
  { "pressKey": "home" }
]
```

| Command | Value |
|---|---|
| `launchApp` | Android package name |
| `openUrl` | `https://…` or an app deep link (`myapp://…`) |
| `tapOn`, `longPressOn` | selector |
| `inputText` | text (ASCII over adb) |
| `pressKey` | `home`, `back`, `recents`, `power`, `wake`, `volume_up`, `volume_down` |
| `swipe` | finger direction `up`/`down`/`left`/`right`, or `{x1,y1,x2,y2}` |
| `scrollUntilVisible` | selector, plus `direction` (content direction, default `down`) and `maxSwipes` (default 8) |
| `assertVisible`, `assertNotVisible` | selector, checked once |
| `waitFor` | selector, plus `timeoutMs` (default 8000, max 60000) |
| `wait` | milliseconds (max 30000) |
| `screenshot` | Library label |

## Platform support

| | Android | iPhone | Demo |
|---|---|---|---|
| Snapshot / selectors | uiautomator | not yet (needs WebDriverAgent) | — |
| OCR fallback, `phone_view` | yes | not yet | — |
| Taps, swipes, keys, flows by coordinates | yes | via idb | yes |
| `openUrl` | yes | via idb | — |

iOS element access is the next step. mobile-mcp and agent-device both use
WebDriverAgent for it.

## Testing

```bash
npm test                     # unit tests for selectors, flows and the runner
npm run e2e:mcp              # tool listing + flow/URL validation through MCP
npm run smoke:automation -- R3CX20LQRAX "Despre telefon"   # real phone, opt-in
```

The smoke test only opens Settings, scrolls to the About entry, takes one
screenshot and returns Home. Pass the label in the phone's language.
