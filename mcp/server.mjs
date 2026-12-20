#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { automationTools, callAutomationTool } from './automation-tools.mjs';
import { auditTools, callAuditTool } from './audit-tools.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SERVER_VERSION = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version;
const bridgeCandidates = [
  process.env.PHONEEXPLORER_BRIDGE_FILE,
  process.env.PHONEEXPLORER_DATA_DIR ? join(process.env.PHONEEXPLORER_DATA_DIR, 'mcp-bridge.json') : null,
  process.env.APPDATA ? join(process.env.APPDATA, 'PhoneExplorer', 'mcp-bridge.json') : null,
  join(homedir(), 'Library', 'Application Support', 'PhoneExplorer', 'mcp-bridge.json'),
  join(homedir(), 'Library', 'Application Support', 'phoneexplorer', 'mcp-bridge.json'),
  join(homedir(), '.config', 'PhoneExplorer', 'mcp-bridge.json'),
  join(homedir(), '.config', 'phoneexplorer', 'mcp-bridge.json'),
  join(here, '..', '.data', 'electron-userdata', 'mcp-bridge.json'),
].filter(Boolean);

let cached = null;

function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function bridgeInfo() {
  for (const file of bridgeCandidates) {
    if (!existsSync(file)) continue;
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (data && typeof data.port === 'number' && typeof data.token === 'string') {
        if (!isPidAlive(data.pid)) continue;
        cached = { ...data, file };
        return cached;
      }
    } catch {
      // The app may be writing the file; try the next candidate or retry.
    }
  }
  throw new Error(
    'PhoneExplorer bridge not found. Open PhoneExplorer first, then retry. Checked: ' +
      bridgeCandidates.join(', '),
  );
}

async function bridgeRequest(method, path, body, timeoutMs = 60_000) {
  const info = await bridgeInfo();
  const response = await fetch(`http://127.0.0.1:${info.port}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${info.token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const payload = await response.json().catch(() => ({ ok: false, error: 'Invalid bridge response.' }));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `Bridge HTTP ${response.status}`);
  }
  return payload;
}

function textResult(value) {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  };
}

function imageResult(dataUrl, caption) {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw new Error('The bridge returned an invalid image.');
  const content = [{ type: 'image', data: match[2], mimeType: `image/${match[1]}` }];
  if (caption) content.unshift({ type: 'text', text: caption });
  return { content };
}

function errorResult(error) {
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
  };
}

const AGENT_DESKTOP_CANDIDATES = [
  process.env.AGENT_DESKTOP_BIN,
  join(homedir(), '.npm-global', 'bin', 'agent-desktop'),
  '/opt/homebrew/bin/agent-desktop',
  '/usr/local/bin/agent-desktop',
  'agent-desktop',
].filter(Boolean);

let desktop = null;

function cleanupDesktop() {
  const active = desktop;
  desktop = null;
  if (active?.child && active.child.exitCode === null && !active.child.killed) {
    try {
      active.child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

async function startAgentDesktop() {
  for (const bin of AGENT_DESKTOP_CANDIDATES) {
    if (bin.includes('/') && !existsSync(bin)) continue;
    try {
      const child = spawn(bin, ['mcp'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      const pending = new Map();
      let seq = 0;
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        try {
          const message = JSON.parse(line);
          const resolve = pending.get(message.id);
          if (resolve) {
            pending.delete(message.id);
            resolve(message);
          }
        } catch {
          // Ignore non-JSON diagnostics; agent-desktop logs to stderr.
        }
      });
      child.stderr.on('data', (chunk) => {
        process.stderr.write(`[agent-desktop] ${String(chunk)}`);
      });
      child.once('error', () => undefined);
      const request = (method, params) =>
        new Promise((resolve, reject) => {
          const id = `desktop-${++seq}`;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`agent-desktop ${method} timed out`));
          }, 30_000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            if (message.error) reject(new Error(message.error.message || 'agent-desktop error'));
            else resolve(message.result);
          });
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
      await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'phoneexplorer-mcp', version: SERVER_VERSION },
      });
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
      );
      const listed = await request('tools/list', {});
      const desktopTools = Array.isArray(listed?.tools)
        ? listed.tools.filter((tool) => tool && typeof tool.name === 'string')
        : [];
      if (desktopTools.length === 0) {
        child.kill('SIGTERM');
        continue;
      }
      child.once('exit', () => {
        desktop = null;
      });
      process.stderr.write(`[agent-desktop] connected (${desktopTools.length} tools)\n`);
      return {
        child,
        tools: desktopTools,
        call: async (name, args) => {
          const result = await request('tools/call', { name, arguments: args || {} });
          return result;
        },
      };
    } catch (error) {
      process.stderr.write(
        `[agent-desktop] ${bin}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  return null;
}

const DEVICE_ID_PROP = {
  deviceId: { type: 'string', description: 'Optional target device id or serial (from phone_status).' },
};

const localTools = [
  {
    name: 'phone_status',
    description: 'Show the connected PhoneExplorer device, active device and screenshot folder.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_select_device',
    description: 'Select an active PhoneExplorer device by id. Use phone_status to list ids.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'phone_refresh',
    description: 'Refresh connected phones and return the updated device list.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_screenshot',
    description: 'Capture the target phone screen, save it to the dated Library folder, and return the image.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        label: { type: 'string', description: 'Short label for the Library item.' },
        caption: { type: 'string', description: 'One-line description for the Library item.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'phone_tap',
    description: 'Tap inside the target phone. x and y are normalized 0..1.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        x: { type: 'number', minimum: 0, maximum: 1 },
        y: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'phone_swipe',
    description: 'Swipe inside the target phone. Coordinates are normalized 0..1.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        x1: { type: 'number', minimum: 0, maximum: 1 },
        y1: { type: 'number', minimum: 0, maximum: 1 },
        x2: { type: 'number', minimum: 0, maximum: 1 },
        y2: { type: 'number', minimum: 0, maximum: 1 },
        durationMs: { type: 'number', minimum: 100, maximum: 2000 },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'phone_key',
    description: 'Press a hardware/navigation key: home, back, recents, power, wake, volume_up or volume_down.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        key: {
          type: 'string',
          enum: ['home', 'back', 'recents', 'power', 'wake', 'volume_up', 'volume_down'],
        },
      },
      required: ['key'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'phone_launch_app',
    description: 'Launch an installed Android package or iOS bundle id on the target phone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        package: { type: 'string', description: 'Android package name or iOS bundle identifier.' },
      },
      required: ['package'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'phone_dump_ui',
    description: 'Return the Android UI hierarchy for native controls on the target device. Unity apps may expose only one surface.',
    inputSchema: { type: 'object', properties: { ...DEVICE_ID_PROP }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_list_screenshots',
    description: 'List screenshots in the PhoneExplorer Library with their ids, captions, dates and paths. Returns the newest page; pass offset to page through older captures.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 400, description: 'Page size (default 120).' },
        offset: { type: 'number', minimum: 0, description: 'Entries to skip for the next page.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_get_screenshot',
    description: 'Return a Library screenshot image by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_create_artefact',
    description: 'Create a dated Artefacts document from selected Library screenshot ids. Up to 24 screens.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        subtitle: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 24 },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'phone_get_artefact',
    description: 'Return the newest Artefacts document metadata and page titles without embedding images.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_record_start',
    description: 'Start a phone recording with the same video + periodic screenshot pipeline as the app.',
    inputSchema: { type: 'object', properties: { ...DEVICE_ID_PROP }, additionalProperties: false },
  },
  {
    name: 'phone_record_stop',
    description: 'Stop the active phone recording, pull the video, extract frames and return Library screenshots metadata.',
    inputSchema: { type: 'object', properties: { ...DEVICE_ID_PROP }, additionalProperties: false },
  },
  {
    name: 'phone_remote_status',
    description: 'Inspect Tailscale Remote MCP Serve status, DNS URL, and active token expiry.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'phone_remote_enable',
    description: 'Expose the loopback PhoneExplorer bridge over private Tailscale Serve HTTPS with a short-lived bearer token.',
    inputSchema: {
      type: 'object',
      properties: {
        httpsPort: { type: 'integer', minimum: 443, maximum: 65535 },
        ttlHours: { type: 'number', minimum: 1, maximum: 168 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'phone_remote_disable',
    description: 'Disable Tailscale Serve HTTPS proxying and revoke active remote bearer tokens.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'phone_remote_rotate_token',
    description: 'Rotate the Tailscale Remote MCP bearer token while keeping the tunnel active.',
    inputSchema: {
      type: 'object',
      properties: {
        ttlHours: { type: 'number', minimum: 1, maximum: 168 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

const desktopClient = await startAgentDesktop().catch(() => null);
const tools = [...localTools, ...automationTools, ...auditTools];
if (desktopClient) {
  desktop = desktopClient;
  tools.push(...desktopClient.tools);
}

async function callTool(name, args) {
  if (name.startsWith('desktop_')) {
    if (!desktop) throw new Error('agent-desktop is not available. Install it and restart PhoneExplorer.');
    return desktop.call(name, args);
  }
  const automated = await callAutomationTool(name, args, { bridgeRequest, textResult, imageResult });
  if (automated) return automated;
  const audited = await callAuditTool(name, args, { bridgeRequest, textResult });
  if (audited) return audited;
  switch (name) {
    case 'phone_status':
      return textResult(await bridgeRequest('GET', '/v1/status'));
    case 'phone_select_device':
      return textResult(await bridgeRequest('POST', '/v1/select', args));
    case 'phone_refresh':
      return textResult(await bridgeRequest('POST', '/v1/refresh', {}));
    case 'phone_screenshot': {
      const payload = await bridgeRequest('POST', '/v1/screenshot', {
        label: args.label || 'MCP screenshot',
        caption: args.caption || 'Captured through MCP.',
        ...(args.deviceId ? { deviceId: args.deviceId } : {}),
      });
      return imageResult(payload.screenshot.image, `Saved ${payload.screenshot.id}`);
    }
    case 'phone_tap':
      return textResult(await bridgeRequest('POST', '/v1/tap', args));
    case 'phone_swipe':
      return textResult(await bridgeRequest('POST', '/v1/swipe', args));
    case 'phone_key':
      return textResult(await bridgeRequest('POST', '/v1/key', args));
    case 'phone_launch_app':
      return textResult(await bridgeRequest('POST', '/v1/open-app', args));
    case 'phone_dump_ui':
      return textResult(await bridgeRequest('POST', '/v1/ui', args));
    case 'phone_list_screenshots': {
      const query = new URLSearchParams();
      if (args?.limit !== undefined) query.set('limit', String(args.limit));
      if (args?.offset !== undefined) query.set('offset', String(args.offset));
      const suffix = query.size ? `?${query}` : '';
      const payload = await bridgeRequest('GET', `/v1/screenshots${suffix}`);
      return textResult({
        screenshots: payload.screenshots.map(({ thumbnail: _thumbnail, ...shot }) => shot),
      });
    }
    case 'phone_get_screenshot': {
      const payload = await bridgeRequest('GET', `/v1/screenshot-image?id=${encodeURIComponent(args.id)}`);
      return imageResult(payload.image, args.id);
    }
    case 'phone_create_artefact':
      return textResult(
        await bridgeRequest('POST', '/v1/artefacts', {
          title: args.title,
          subtitle: args.subtitle,
          ids: args.ids,
        }),
      );
    case 'phone_get_artefact':
      return textResult(await bridgeRequest('GET', '/v1/artefact'));
    case 'phone_record_start':
      return textResult(await bridgeRequest('POST', '/v1/record/start', args));
    case 'phone_record_stop':
      return textResult(await bridgeRequest('POST', '/v1/record/stop', args));
    case 'phone_remote_status':
      return textResult(await bridgeRequest('GET', '/v1/remote/status'));
    case 'phone_remote_enable':
      return textResult(await bridgeRequest('POST', '/v1/remote/enable', args));
    case 'phone_remote_disable':
      return textResult(await bridgeRequest('POST', '/v1/remote/disable', {}));
    case 'phone_remote_rotate_token':
      return textResult(await bridgeRequest('POST', '/v1/remote/rotate', args));
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    return {
      protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'phoneexplorer', version: SERVER_VERSION },
    };
  }
  if (method === 'server/discover') return undefined;
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return {
      resultType: 'complete',
      tools,
      ttlMs: 0,
      cacheScope: 'private',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'phoneexplorer', version: SERVER_VERSION } },
    };
  }
  if (method === 'tools/call') {
    try {
      const result = await callTool(params?.name, params?.arguments || {});
      return {
        ...result,
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
      };
    } catch (error) {
      return { ...errorResult(error), resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
    }
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return undefined;
  if (id !== undefined) throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  return undefined;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    process.stderr.write('mcp: invalid JSON input\n');
    return;
  }
  const isNotification = message.id === undefined;
  if (process.env.PHONEEXPLORER_MCP_DEBUG === '1') {
    process.stderr.write(`recv ${JSON.stringify({ id: message.id, method: message.method })}\n`);
  }
  void handle(message)
    .then((result) => {
      if (isNotification || result === undefined) return;
      if (process.env.PHONEEXPLORER_MCP_DEBUG === '1') {
        process.stderr.write(`send ${JSON.stringify({ id: message.id, method: message.method })}\n`);
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    })
    .catch((error) => {
      if (isNotification) return;
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: error.code || -32603, message: error.message || String(error) },
        }) + '\n',
      );
    });
});

rl.on('close', () => {
  cleanupDesktop();
  process.exit(0);
});

process.once('SIGINT', () => {
  cleanupDesktop();
  process.exit(0);
});
process.once('SIGTERM', () => {
  cleanupDesktop();
  process.exit(0);
});
process.on('exit', cleanupDesktop);

process.stderr.write('phoneexplorer-mcp ready\n');
