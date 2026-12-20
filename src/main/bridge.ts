import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import type { AppState, ArtefactSection, KeyAction, Screenshot } from '../shared/types';
import type { DeviceManager } from './services/manager';
import { BridgeRequestError } from './bridge-errors';
import { AUTOMATION_PATHS, createAutomationRoutes } from './bridge-automation';
import { AUDIT_GET_PATHS, AUDIT_POST_PATHS, createAuditRoutes } from './bridge-audit';
import { handleHttpMcpMessage } from './mcp-http';

const KEY_ACTIONS = new Set<KeyAction>([
  'home',
  'back',
  'recents',
  'power',
  'wake',
  'volume_up',
  'volume_down',
]);

const PACKAGE_RE = /^[A-Za-z0-9_.]+$/;

interface BridgeOptions {
  manager: DeviceManager;
}

export interface BridgeHandle {
  port: number;
  token: string;
  file: string;
  close: () => Promise<void>;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function fail(res: ServerResponse, status: number, message: string): void {
  json(res, status, { ok: false, error: message });
}

/** Constant-time bearer token comparison. */
export function tokensEqual(supplied: string, expected: string): boolean {
  const left = Buffer.from(supplied, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function body(req: IncomingMessage, limit = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) throw new BridgeRequestError('Request body is too large.', 413);
    chunks.push(buffer);
  }
  if (total === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BridgeRequestError('Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function text(value: unknown, field: string, max = 500): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BridgeRequestError(`${field} must be a non-empty string.`);
  }
  return value.trim().slice(0, max);
}

function number(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new BridgeRequestError(`${field} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function optionalDeviceId(input: Record<string, unknown>): string | undefined {
  return typeof input.deviceId === 'string' && input.deviceId.trim()
    ? input.deviceId.trim().slice(0, 200)
    : undefined;
}

async function summarizeState(state: AppState, manager: DeviceManager): Promise<Record<string, unknown>> {
  const active = state.devices.find((device) => device.id === state.activeDeviceId) ?? null;
  return {
    ok: true,
    app: 'PhoneExplorer',
    version: state.version,
    pid: process.pid,
    activeDevice: active
      ? {
          id: active.id,
          name: active.name,
          serial: active.serial,
          platform: active.platform,
          isDemo: active.isDemo,
          resolution: active.resolution,
        }
      : null,
    devices: state.devices.map((device) => ({
      id: device.id,
      name: device.name,
      serial: device.serial,
      platform: device.platform,
      isDemo: device.isDemo,
    })),
    screenshotFolder: await manager.getScreenshotsFolder(),
  };
}

function artSummary(doc: Awaited<ReturnType<DeviceManager['getArtefact']>>): unknown {
  if (!doc) return null;
  return {
    ...doc,
    sections: doc.sections.map(({ image: _image, ...rest }) => rest),
  };
}

async function screenshotPayload(shot: Screenshot, manager: DeviceManager): Promise<Record<string, unknown>> {
  const image = await manager.loadScreenshot(shot.id);
  return {
    ...shot,
    image,
  };
}

async function makeArtefact(
  manager: DeviceManager,
  input: Record<string, unknown>,
): Promise<unknown> {
  const ids = Array.isArray(input.ids)
    ? input.ids.filter((id): id is string => typeof id === 'string').slice(0, 24)
    : [];
  if (ids.length === 0) throw new Error('ids must contain at least one screenshot id.');
  const all = await manager.listScreenshots({ ids });
  const chosen = ids
    .map((id) => all.find((shot) => shot.id === id))
    .filter((shot): shot is Screenshot => Boolean(shot));
  if (chosen.length === 0) throw new Error('No matching screenshots were found.');
  const sections: ArtefactSection[] = [];
  for (const shot of chosen) {
    const image = await manager.loadScreenshot(shot.id);
    const boxes = await manager.ocrScreenshot(shot.id).catch(() => []);
    const title =
      boxes
        .map((box) => box.text.trim())
        .filter(
          (value) =>
            value.length >= 4 &&
            !/^\d|^\d{1,2}:\d{2}|a\.m\.|p\.m\.|battery|baterie|wi-fi|notification|^[$€£]/i.test(value),
        )
        .sort((a, b) => b.length - a.length)[0]
        ?.slice(0, 60) ??
      shot.caption?.slice(0, 60) ??
      shot.deviceName ??
      'Library screenshot';
    sections.push({
      id: shot.id,
      title,
      description:
        shot.caption ??
        `Selected from the Library · ${new Date(shot.createdAt).toLocaleString()}`,
      image,
    });
  }
  const doc = await manager.saveArtefact({
    title: typeof input.title === 'string' && input.title.trim()
      ? input.title.trim().slice(0, 120)
      : `Selected screens · ${new Date().toLocaleDateString()}`,
    subtitle:
      typeof input.subtitle === 'string' && input.subtitle.trim()
        ? input.subtitle.trim().slice(0, 300)
        : `${sections.length} screenshots selected through the MCP bridge.`,
    deviceName: 'MCP · Screenshot Library',
    sections,
    quiet: true,
  });
  return artSummary(doc);
}

function route(
  pathname: string,
): string {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized;
}

export async function startMcpBridge({ manager }: BridgeOptions): Promise<BridgeHandle> {
  const token = randomBytes(32).toString('hex');
  const file = join(app.getPath('userData'), 'mcp-bridge.json');
  const automation = createAutomationRoutes(manager);
  const audit = createAuditRoutes(manager);

  // Device selection is shared by REST and HTTP MCP. Hold it until the action settles.
  const serialQueue = () => {
    let tail = Promise.resolve();
    let pending = 0;
    return <T>(run: () => Promise<T>): Promise<T> => {
      if (pending >= 5) {
        return Promise.reject(new BridgeRequestError('The bridge is busy. Retry shortly.', 409));
      }
      pending++;
      const result = tail.then(run).finally(() => { pending--; });
      tail = result.then(() => undefined, () => undefined);
      return result;
    };
  };
  const devices = serialQueue();
  const management = serialQueue();
  const dispatchRoute = (remoteToken: string | null, ...args: Parameters<typeof runRoute>) => {
    const run = () => {
      if (remoteToken !== null && !manager.verifyRemoteToken(remoteToken)) {
        throw new BridgeRequestError('Remote access expired or was revoked.', 401);
      }
      return runRoute(...args);
    };
    if (args[0] !== 'POST') return run();
    return args[1].startsWith('/v1/remote/') ? management(run) : devices(run);
  };

  const runRoute = async (
    method: string,
    path: string,
    url: URL,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> => {
    if (method === 'GET') {
      if (path === '/v1/health') {
        return { ok: true, app: 'PhoneExplorer', version: app.getVersion() };
      }
      if (path === '/v1/status') {
        return await summarizeState(manager.getState(), manager);
      }
      if (path === '/v1/devices') {
        return { ok: true, devices: manager.getState().devices };
      }
      if (path === '/v1/screenshots') {
        const limitRaw = Number(url.searchParams.get('limit'));
        const offsetRaw = Number(url.searchParams.get('offset'));
        const shots = await manager.listScreenshots({
          limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(400, Math.round(limitRaw)) : 120,
          offset: Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.round(offsetRaw) : 0,
        });
        return {
          ok: true,
          screenshots: shots.map((shot) => ({
            id: shot.id,
            name: shot.name,
            createdAt: shot.createdAt,
            width: shot.width,
            height: shot.height,
            deviceName: shot.deviceName,
            caption: shot.caption,
            group: shot.group,
            thumbnail: shot.thumbnail,
          })),
        };
      }
      if (path === '/v1/screenshot-image') {
        const id = url.searchParams.get('id') ?? '';
        try {
          const image = await manager.loadScreenshot(id);
          return { ok: true, id, image };
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code === 'ENOENT' || (error instanceof Error && /Invalid screenshot name/i.test(error.message))) {
            throw new BridgeRequestError('Screenshot not found.', 404);
          }
          throw error;
        }
      }
      if (path === '/v1/artefact') {
        return { ok: true, artefact: artSummary(await manager.getArtefact()) };
      }
      if (path === '/v1/remote/status') {
        return { ok: true, ...(await manager.remoteStatus()) };
      }
      if (AUDIT_GET_PATHS.has(path)) {
        return { ok: true, ...(await audit.handleGet(path, url)) };
      }
      return null;
    }

    if (method !== 'POST') return null;

    if (path === '/v1/automation/new-run') {
      const id = text(input.deviceId, 'deviceId', 200);
      await manager.resolveTargetDevice(id);
      const key = manager.activeDeviceKey();
      if (!key) throw new BridgeRequestError('Select an online phone.', 409);
      await manager.beginVisionRun(id);
      automation.beginRun(key);
      return { ok: true };
    }
    if (path === '/v1/select') {
      const id = text(input.id, 'id', 200);
      await manager.resolveTargetDevice(id);
      return await summarizeState(manager.getState(), manager);
    }
    if (path === '/v1/refresh') {
      const state = await manager.refreshDevices();
      return await summarizeState(state, manager);
    }
    if (path === '/v1/remote/enable') {
      const httpsPort =
        input.httpsPort !== undefined ? number(input.httpsPort, 'httpsPort', 443, 65_535) : undefined;
      const ttlHours = input.ttlHours !== undefined ? number(input.ttlHours, 'ttlHours', 1, 168) : undefined;
      return { ok: true, ...(await manager.remoteEnable({ httpsPort, ttlHours })) };
    }
    if (path === '/v1/remote/disable') {
      return { ok: true, ...(await manager.remoteDisable()) };
    }
    if (path === '/v1/remote/rotate') {
      const ttlHours = input.ttlHours !== undefined ? number(input.ttlHours, 'ttlHours', 1, 168) : undefined;
      return { ok: true, ...(await manager.remoteRotateToken(ttlHours)) };
    }
    if (path === '/v1/screenshot') {
      await manager.resolveTargetDevice(optionalDeviceId(input));
      const shot = await manager.capturePhoneScreen({
        label: typeof input.label === 'string' ? input.label : 'MCP screenshot',
        caption: typeof input.caption === 'string' ? input.caption : 'Captured through the MCP bridge.',
        group: 'mcp',
        quiet: true,
      });
      return { ok: true, screenshot: await screenshotPayload(shot, manager) };
    }
    if (path === '/v1/tap') {
      await manager.resolveTargetDevice(optionalDeviceId(input));
      await manager.tap(number(input.x, 'x', 0, 1), number(input.y, 'y', 0, 1));
      return { ok: true };
    }
    if (path === '/v1/swipe') {
      await manager.resolveTargetDevice(optionalDeviceId(input));
      await manager.swipe(
        number(input.x1, 'x1', 0, 1),
        number(input.y1, 'y1', 0, 1),
        number(input.x2, 'x2', 0, 1),
        number(input.y2, 'y2', 0, 1),
        typeof input.durationMs === 'number'
          ? Math.max(100, Math.min(2000, Math.round(input.durationMs)))
          : 320,
      );
      return { ok: true };
    }
    if (path === '/v1/key') {
      const key = text(input.key, 'key', 20) as KeyAction;
      if (!KEY_ACTIONS.has(key)) throw new BridgeRequestError('Unsupported key.');
      await manager.resolveTargetDevice(optionalDeviceId(input));
      await manager.press(key);
      return { ok: true };
    }
    if (path === '/v1/open-app') {
      const packageName = text(input.package, 'package', 200);
      if (!PACKAGE_RE.test(packageName)) throw new BridgeRequestError('Invalid Android package name.');
      await manager.resolveTargetDevice(optionalDeviceId(input));
      await manager.openApp(packageName);
      return { ok: true };
    }
    if (path === '/v1/ui') {
      await manager.resolveTargetDevice(optionalDeviceId(input));
      return { ok: true, nodes: await manager.dumpAndroidUi() };
    }
    if (path === '/v1/record/start') {
      await manager.resolveTargetDevice(optionalDeviceId(input));
      return { ok: true, recording: await manager.startPhoneRecording() };
    }
    if (path === '/v1/record/stop') {
      const result = await manager.stopPhoneRecording(optionalDeviceId(input));
      return {
        ok: true,
        recording: {
          ...result,
          screenshots: result.screenshots.map(({ thumbnail: _thumbnail, ...shot }) => shot),
        },
      };
    }
    if (AUTOMATION_PATHS.has(path)) {
      return { ok: true, ...(await automation.handle(path, input)) };
    }
    if (AUDIT_POST_PATHS.has(path)) {
      return { ok: true, ...(await audit.handlePost(path, input)) };
    }
    if (path === '/v1/artefacts') {
      return { ok: true, artefact: await makeArtefact(manager, input) };
    }
    return null;
  };

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const origin = req.socket.remoteAddress ?? '';
      if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(origin)) {
        fail(res, 403, 'Loopback connections only.');
        return;
      }
      const auth = req.headers.authorization ?? '';
      const supplied = auth.startsWith('Bearer ')
        ? auth.slice(7)
        : String(req.headers['x-phoneexplorer-token'] ?? '');
      const local = tokensEqual(supplied, token);
      if (!local && !manager.verifyRemoteToken(supplied)) {
        fail(res, 401, 'Missing or invalid bridge token.');
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = route(url.pathname);
      const method = req.method ?? 'GET';

      if (!local && (path.startsWith('/v1/remote/') || path === '/v1/automation/new-run')) {
        fail(res, 403, 'This operation requires the local bridge token.');
        return;
      }
      if (method !== 'GET' && method !== 'POST') {
        fail(res, 405, 'Method not allowed.');
        return;
      }
      const input = method === 'POST' ? await body(req) : {};

      if (method === 'POST' && path === '/mcp') {
        const mcpResult = await handleHttpMcpMessage(async (m, p, bodyArg, queryArg) => {
          if (!local && (p.startsWith('/v1/remote/') || p === '/v1/automation/new-run')) {
            throw new BridgeRequestError('This operation requires the local bridge token.', 403);
          }
          const targetUrl = new URL(`http://127.0.0.1${p}`);
          if (queryArg) {
            for (const [k, v] of Object.entries(queryArg)) targetUrl.searchParams.set(k, v);
          }
          const payload = await dispatchRoute(local ? null : supplied, m, p, targetUrl, bodyArg ?? {});
          if (!payload) throw new Error(`Unknown bridge endpoint: ${p}`);
          return payload;
        }, input);
        if (mcpResult.isNotification) {
          res.writeHead(202, { 'cache-control': 'no-store' });
          res.end();
          return;
        }
        json(res, mcpResult.status, mcpResult.body);
        return;
      }

      const payload = await dispatchRoute(local ? null : supplied, method, path, url, input);
      if (!payload) {
        fail(res, method === 'GET' ? 405 : 404, 'Unknown bridge endpoint.');
        return;
      }
      json(res, 200, payload);
    } catch (error) {
      const status =
        error instanceof BridgeRequestError
          ? error.statusCode
          : error instanceof SyntaxError
            ? 400
            : 500;
      fail(res, status, error instanceof Error ? error.message : String(error));
    }
  };
  const server: Server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind the MCP bridge.');
  const record = {
    app: 'PhoneExplorer',
    version: app.getVersion(),
    pid: process.pid,
    port: address.port,
    token,
    createdAt: Date.now(),
    file,
  };
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporary, file);
  console.error(`[mcp-bridge] listening on 127.0.0.1:${address.port}`);

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(file, { force: true }).catch(() => undefined);
  };
  return { port: address.port, token, file, close };
}
