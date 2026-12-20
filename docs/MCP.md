# PhoneExplorer MCP bridge

PhoneExplorer can be driven from Codex, Claude Code, DeepSeek or any other MCP
client. The app exposes a token-authenticated loopback bridge; the companion
server translates MCP stdio calls into bridge requests.

```
MCP client → mcp/server.mjs → 127.0.0.1 bridge → PhoneExplorer → adb / Library / Artefacts
```

## Start the app

Open PhoneExplorer normally. The bridge starts with the app and writes:

```text
~/Library/Application Support/PhoneExplorer/mcp-bridge.json
```

On Windows the file is `%APPDATA%\PhoneExplorer\mcp-bridge.json`; on Linux it is
`~/.config/PhoneExplorer/mcp-bridge.json`. Set `PHONEEXPLORER_BRIDGE_FILE` to point the
server somewhere else.

The file contains the loopback port and a one-time bearer token. It is written
with mode `0600` and removed on quit. The server ignores bridge files whose `pid` is no
longer alive.

## Register the server

### Codex

`~/.codex/config.toml`

```toml
[mcp_servers.phoneexplorer]
command = "node"
args = ["/path/to/PhoneExplorer/mcp/server.mjs"]
startup_timeout_sec = 20
```

For the installed Mac app:

```toml
args = ["/Applications/PhoneExplorer.app/Contents/Resources/mcp/server.mjs"]
```

### Claude Code

The repository includes [`.mcp.json`](../.mcp.json), so Claude Code opened in this
project will offer the **phoneexplorer** server. Restart Claude Code and approve the
project server if prompted.

If `claude mcp add` reports the config is locked, use the project `.mcp.json`
instead of editing the global file while Claude Desktop is running.

### DeepSeek or any generic MCP client

```json
{
  "mcpServers": {
    "phoneexplorer": {
      "command": "node",
      "args": ["/path/to/PhoneExplorer/mcp/server.mjs"]
    }
  }
}
```

Set `PHONEEXPLORER_BRIDGE_FILE` only when the bridge file lives elsewhere.

## Tools

| Tool | Read/write | Purpose |
|---|---|---|
| `phone_status` | read | Active device, version, folder |
| `phone_refresh` | read | Re-scan connected phones |
| `phone_select_device` | write | Select a device id from status |
| `phone_screenshot` | write | Capture, save to date folder, return image |
| `phone_tap` | write | Normalized tap |
| `phone_swipe` | write | Normalized swipe |
| `phone_key` | write | Home/back/recents/power/wake/volume |
| `phone_launch_app` | write | Launch an installed package |
| `phone_dump_ui` | read | Android UI hierarchy |
| `phone_list_screenshots` | read | Library entries and ids |
| `phone_get_screenshot` | read | Return one image |
| `phone_create_artefact` | write | Date-folder document from selected ids |
| `phone_get_artefact` | read | Newest document metadata |
| `phone_record_start` | write | Start video + 2s screenshot recording |
| `phone_record_stop` | write | Stop, pull video, extract screenshots |
| `phone_snapshot` | read | Compact element list with `@e1` refs (+ optional OCR text) |
| `phone_view` | read | Downscaled live JPEG, not saved to the Library |
| `phone_tap_on` | write | Tap by text, resource id or `@ref` (OCR fallback) |
| `phone_long_press` | write | Long-press by selector or normalized point |
| `phone_type_text` | write | Type text, optionally tapping a field first |
| `phone_wait_for` | read | Wait for an element to appear or disappear |
| `phone_assert` | read | One-shot visible / not-visible check |
| `phone_scroll_until_visible` | write | Scroll until an element is on screen |
| `phone_open_url` | write | Open a web URL or app deep link |
| `phone_run_flow` | write | Run a Maestro-style JSON flow in one call |
| `phone_cdp_targets` | read | List open Chrome / WebAPK / WebView DevTools pages over ADB |
| `phone_cdp_inspect` | read | Capture CDP console errors, exceptions, HTTP failures, WS state & DOM overflow |
| `phone_audit_run` | write | Run a declarative audit (Android or iOS, optional `--loop`) & save Artefact |
| `phone_audit_parity` | write | Run an audit sequentially across both Android & iPhone and score cross-platform parity |
| `phone_audit_latest` | read | Load the latest stored Audit Artefact + `nextTaskPrompt` handoff |
| `phone_audit_list` | read | List recent stored Audit Artefacts in the Library |
| `phone_ui_ground` | write | Local Ollama (`qwen3.5:4b`/`qwen3-vl`) or BYOK vision grounding with safety guard |
| `phone_artemis_status` | read | Inspect optional ARTEMIS daemon & Accessibility Helper status |
| `phone_artemis_run` | write | Start an autonomous ARTEMIS Flash/Pro QA task |
| `phone_artemis_stop` | write | Stop an active ARTEMIS task |
| `phone_artemis_session` | read | Inspect steps and final result for an ARTEMIS session |
| `phone_remote_status` | read | Inspect Tailscale Remote MCP Serve status & bearer expiry |
| `phone_remote_enable` | write | Expose `POST /mcp` over private Tailscale HTTPS with a 256-bit bearer token |
| `phone_remote_disable` | write | Turn off Tailscale Serve HTTPS proxying and revoke active tokens |
| `phone_remote_rotate_token` | write | Rotate the Tailscale Remote MCP bearer token without stopping Serve |

After verifying the previous transaction, a local operator can start an independent run with `POST /v1/automation/new-run`, the local bridge token and a JSON body containing `deviceId`. This clears submission history and cached selectors for that phone. Switching phones preserves each phone’s history.

Use the optional `deviceId` on supported tools to target a specific phone. Guarded selector, flow and vision actions check for rapid duplicate submissions and require `confirmMoney: true` for recognized payment controls in every safety mode. Raw coordinates such as `phone_tap` bypass these checks. Inspect the screen and confirm the target before using them.

See [AUTOMATION.md](AUTOMATION.md) for selectors and flows, and [AUDIT.md](AUDIT.md) for CDP diagnostics, looped audits, Library handoffs, and Local Vision.

Screenshots created through MCP use the same current-date folders and Library
index as the UI. Artefacts are written under `Artefacts/<YYYY-MM-DD>/`.

## Security

- Loopback only; the server rejects non-local socket addresses.
- Every request needs the bearer token from `mcp-bridge.json`, compared in constant time.
- Validation failures return HTTP 400/409 (bad body, package, key, selector or `outputDir`),
  unknown endpoints 404 and unexpected failures 500, so MCP clients see the real cause.
- No arbitrary shell tool is exposed.
- Coordinates are normalized and bounded.
- Package names and keys are allowlisted.
- The bridge rejects oversized bodies and unknown endpoints.
- Recording/tap/swipe/launch are marked destructive to MCP clients.
- Flows are validated before any step runs: unknown commands, non-allowlisted
  keys, malformed package names and `file:`/`content:`/`intent:`/`javascript:`
  URLs are rejected. Automation calls are serialized per phone.
- `phone_audit_run` uses the in-app audit runtime by default: `spec.backendCommand` is
  ignored unless the app runs with `PHONEEXPLORER_ALLOW_AUDIT_BACKEND=1`, and an explicit
  `skipBackend: false` with a `backendCommand` is rejected without it.
- `outputDir` must resolve inside the system temp directory or the PhoneExplorer
  `Artefacts` folder (symlinks are canonicalized first).
- `phone_list_screenshots` pages the Library with `limit` (1–400, default 120) and `offset`.

## Remote clients (Tailscale Streamable HTTP `/mcp`)

A cloud Codex, Claude, or remote CI runner can connect to PhoneExplorer safely over your private tailnet without ever binding the bridge to `0.0.0.0`:

1. Call `phone_remote_enable` (or `POST /v1/remote/enable`).
2. PhoneExplorer keeps listening strictly on `127.0.0.1` and invokes `tailscale serve --bg --https=8443 http://127.0.0.1:<port>` with a fresh 32-byte constant-time verified bearer token (default 24 h TTL).
3. Point the remote MCP client at `https://<your-mac>.tailnet.ts.net:8443/mcp` with `Authorization: Bearer <token>`.
4. Use the **local stdio companion** for all `phone_remote_*` commands, including `phone_remote_rotate_token` and `phone_remote_disable`. The remote HTTP endpoint does not expose these commands.

The public [MCP setup service](https://mcp-roan-three.vercel.app/mcp) in `server.json` exposes read-only setup instructions. Device actions require your local companion or private Tailscale endpoint.

## Test

```bash
npm run e2e:mcp
```

This launches the app with an isolated data directory, starts the MCP server,
initializes the protocol, lists tools and calls `phone_status`.

## Verified clients

- Claude Code: the project `.mcp.json` starts `mcp/server.mjs` with `node` from the
  repository root; no machine-specific paths are required.
- Codex: add the `[mcp_servers.phoneexplorer]` block shown above.
- Generic MCP clients: `npm run e2e:mcp` initializes the protocol, lists **35 phone
  tools** and calls `phone_status`; `agent-desktop` tools are added on top when installed.
- If a client sends an MCP `server/discover` probe and stalls, set
  `MCP_PROTOCOL_NEGOTIATION=legacy` for that client.

## agent-desktop integration

The PhoneExplorer MCP server also proxies **agent-desktop** when it is installed.
That adds 67 `desktop_*` tools to the same MCP connection:

```text
desktop_status, desktop_snapshot, desktop_find, desktop_click,
desktop_type, desktop_key, desktop_scroll, desktop_screenshot,
desktop_launch, desktop_list_windows, desktop_clipboard_get, ...
```

Install once:

```bash
npm install -g agent-desktop
agent-desktop status
agent-desktop permissions --guide
```

The server looks for `agent-desktop` in `AGENT_DESKTOP_BIN`,
`~/.npm-global/bin`, `/opt/homebrew/bin`, and `/usr/local/bin`. If it is not
available, the phone tools still work and the desktop tools are simply absent.

When `agent-desktop` is connected the tool list grows accordingly, for example:

```text
agent-desktop connected (67 tools)
phoneexplorer tools: 102 (35 phone + 67 desktop)
```

Desktop automation can read private app content and act on any accessible app.
Use it only with user permission, prefer headless semantic actions, and review
the `desktop_*` tool results before continuing.
