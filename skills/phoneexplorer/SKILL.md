---
name: phoneexplorer
description: Control, mirror, visually ground, and audit real Android phones and iPhones on desktop via PhoneExplorer's MCP bridge (stdio and Tailscale Streamable HTTP). Use for real-device QA, cross-platform parity audits, UHID/WebCodecs low-latency loops, AssistiveTouch/ESP32/BLE-HID iPhone automation, and Playwright/CDP diagnostics.
---

# PhoneExplorer Skill (v0.4.0)

Drive Android phones (`adb`, scrcpy UHID + WebCodecs zero-copy frame capture) and real iPhones (USB `libimobiledevice`/`idb`, ESP32-S3 AirPlay + TCP HID, macOS CoreBluetooth BLE HID, optional external AirPlay subprocess) from Claude Code, Codex, or any MCP client.

## Core Workflow

1. **Discover devices**: call `phone_status` to inspect connected devices and `activeDevice`.
2. **Target a phone (multi-phone safe)**: pass `deviceId` (device `id` or `serial`) directly to any device tool (`phone_snapshot`, `phone_tap_on`, `phone_ui_ground`, `phone_audit_run`, etc.), or switch via `phone_select_device`.
3. **Read the screen fast**:
   - Prefer `phone_snapshot` (`@e1`, `@e2` refs; pass `ocr: true` for games/canvases/iOS).
   - Use `phone_view` (transient JPEG) when inspecting visuals without flooding the Library.
   - Use `phone_ui_ground` for pixel-only targets (`qwen3.5:4b` via Ollama by default, or opt-in BYOK `openai-compatible` / `manina-locate`; dry-run unless `execute: true`).
4. **Respect the Stateful Safety Guard**:
   - `safetyMode` (`ask` | `auto` | `always`) classifies destructive/navigation vs monetary actions.
   - Payment/checkout actions (`pay`, `buy`, `checkout`, `purchase`, `confirm order`) ALWAYS require explicit `confirmMoney: true` and block duplicate rapid money taps.
5. **Cross-platform Parity Audits**:
   - Run `phone_audit_parity` with an `AuditSpec` (and optional `iosSpec`) when both an online Android phone and an iPhone are connected to catch step divergences, overflow deltas, and compute a `0..10` parity score.
6. **Remote Cloud Agents via Tailscale Serve**:
   - Run `phone_remote_enable` on the host Mac to expose `POST /mcp` over private Tailscale HTTPS with a short-lived 256-bit bearer token (`phone_remote_rotate_token` / `phone_remote_disable` to rotate/revoke). Never expose `127.0.0.1` on `0.0.0.0`.
