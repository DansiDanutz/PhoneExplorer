# PhoneExplorer MCP companion

Run PhoneExplorer first, then configure your MCP client:

```json
{
  "mcpServers": {
    "phoneexplorer": {
      "command": "node",
      "args": ["/absolute/path/to/PhoneExplorer/mcp/server.mjs"]
    }
  }
}
```

The server reads the app's loopback bridge file:

```
~/Library/Application Support/PhoneExplorer/mcp-bridge.json
```

(`%APPDATA%\PhoneExplorer\mcp-bridge.json` on Windows,
`~/.config/PhoneExplorer/mcp-bridge.json` on Linux, or `PHONEEXPLORER_BRIDGE_FILE`.)

See [../docs/MCP.md](../docs/MCP.md) for Codex, Claude Code, DeepSeek and
security details.

## Public setup service

The Vercel deployment serves setup guidance at `/`, health at `/health`, and
a read-only MCP resource at `POST /mcp`. It has no access to the local bridge.
For phone tools, run the desktop companion above or connect through the Mac's
authenticated private Tailscale endpoint. Manage remote access locally.
