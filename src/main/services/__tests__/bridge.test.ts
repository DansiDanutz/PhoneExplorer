import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppState } from '../../../shared/types';
import type { DeviceManager } from '../manager';

const state = vi.hoisted(() => ({ userDataDir: '' }));
vi.mock('electron', () => ({
  app: {
    getPath: () => state.userDataDir,
    getVersion: () => '0.3.1',
  },
}));

import { startMcpBridge, tokensEqual, type BridgeHandle } from '../../bridge';

function fakeState(): AppState {
  return {
    devices: [
      {
        id: 'demo-android',
        name: 'Demo Android',
        model: 'Pixel 9 Pro',
        platform: 'android',
        osVersion: 'Android 15',
        connection: 'demo',
        status: 'online',
        serial: 'demo',
        resolution: { width: 402, height: 874 },
        battery: 80,
        isDemo: true,
        controlEngine: 'demo',
        capabilities: { mirror: true, input: true, store: true, launch: true, installFile: false, installedApps: true },
        hint: null,
      },
    ],
    activeDeviceId: 'demo-android',
    version: '0.3.1',
  } as unknown as AppState;
}

let dir = '';
let handle: BridgeHandle | null = null;
const press = vi.fn(async () => undefined);
const openApp = vi.fn(async () => undefined);
const listScreenshots = vi.fn(async () => []);

const manager = {
  verifyRemoteToken: (token: string) => token === 'remote-test',
  resolveTargetDevice: vi.fn(async () => undefined),
  getState: () => fakeState(),
  getScreenshotsFolder: async () => dir,
  automationInput: () => ({
    tap: async () => undefined,
    longPress: async () => undefined,
    swipe: async () => undefined,
    press: async () => undefined,
    typeText: async () => undefined,
    openApp: async () => undefined,
    openUrl: async () => undefined,
  }),
  press,
  openApp,
  listScreenshots,
} as unknown as DeviceManager;

function headers(token?: string, scheme: 'bearer' | 'x' = 'bearer'): Record<string, string> {
  if (!token) return {};
  return scheme === 'bearer' ? { authorization: `Bearer ${token}` } : { 'x-phoneexplorer-token': token };
}

function post(path: string, body: unknown, token = handle?.token): Promise<Response> {
  return fetch(`http://127.0.0.1:${handle?.port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(token) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'phone-bridge-test-'));
  state.userDataDir = dir;
  press.mockClear();
  openApp.mockClear();
  listScreenshots.mockClear();
  handle = null;
});

afterEach(async () => {
  await handle?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

describe('tokensEqual', () => {
  it('accepts only an exact match', () => {
    expect(tokensEqual('abc123', 'abc123')).toBe(true);
    expect(tokensEqual('abc124', 'abc123')).toBe(false);
    expect(tokensEqual('abc12', 'abc123')).toBe(false);
    expect(tokensEqual('', 'abc123')).toBe(false);
  });
});

describe('MCP bridge', () => {
  it('writes the bridge file, rejects missing or wrong tokens, and accepts both token headers', async () => {
    handle = await startMcpBridge({ manager });
    const record = JSON.parse(await readFile(join(dir, 'mcp-bridge.json'), 'utf8')) as {
      port: number;
      token: string;
      pid: number;
    };
    expect(record.port).toBe(handle.port);
    expect(record.token).toMatch(/^[0-9a-f]{64}$/);
    expect(record.pid).toBe(process.pid);

    const base = `http://127.0.0.1:${handle.port}`;
    expect((await fetch(`${base}/v1/health`)).status).toBe(401);
    expect((await fetch(`${base}/v1/health`, { headers: headers('not-the-token') })).status).toBe(401);

    const remote = headers('remote-test');
    expect((await fetch(`${base}/v1/remote/rotate`, { method: 'POST', headers: remote })).status).toBe(403);
    expect((await fetch(`${base}/v1/health`, { headers: remote })).status).toBe(200);

    const ok = await fetch(`${base}/v1/health`, { headers: headers(record.token) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, app: 'PhoneExplorer', version: '0.3.1' });

    const viaHeader = await fetch(`${base}/v1/status`, { headers: headers(record.token, 'x') });
    expect(viaHeader.status).toBe(200);
    expect(await viaHeader.json()).toMatchObject({ ok: true, activeDevice: { id: 'demo-android', isDemo: true } });
  });

  it('maps validation failures to 4xx and unexpected errors to 500', async () => {
    handle = await startMcpBridge({ manager });
    expect((await post('/v1/key', { key: 'explode' })).status).toBe(400);
    expect(press).not.toHaveBeenCalled();
    expect((await post('/v1/key', { key: 'home' })).status).toBe(200);
    expect(press).toHaveBeenCalledWith('home');

    expect((await post('/v1/open-app', { package: 'com.example; reboot' })).status).toBe(400);
    expect((await post('/v1/open-app', { package: 'com.example.app' })).status).toBe(200);
    expect(openApp).toHaveBeenCalledWith('com.example.app');

    expect((await post('/v1/tap', { x: 2, y: 0.5 })).status).toBe(400);
    expect((await post('/v1/key', '{not json')).status).toBe(400);
    expect((await post('/v1/key', '[1,2]')).status).toBe(400);
    expect((await post('/v1/nope', {})).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${handle.port}/v1/nope`, { headers: headers(handle.token) })).status).toBe(405);

    const broken = { ...manager, press: vi.fn(async () => Promise.reject(new Error('adb exploded'))) } as unknown as DeviceManager;
    await handle.close();
    handle = await startMcpBridge({ manager: broken });
    const response = await post('/v1/key', { key: 'back' });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, error: 'adb exploded' });
  });

  it('pages the screenshot list and removes the bridge file on close', async () => {
    handle = await startMcpBridge({ manager });
    const response = await fetch(
      `http://127.0.0.1:${handle.port}/v1/screenshots?limit=5&offset=10`,
      { headers: headers(handle.token) },
    );
    expect(response.status).toBe(200);
    expect(listScreenshots).toHaveBeenCalledWith({ limit: 5, offset: 10 });

    await handle.close();
    handle = null;
    await expect(stat(join(dir, 'mcp-bridge.json'))).rejects.toThrow();
  });

  it('revokes remote access while a device operation is blocked and bounds waiting work', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const tap = vi.fn(() => blocked);
    const devices = { ...manager, tap, remoteDisable: async () => ({ enabled: false }) } as unknown as DeviceManager;
    handle = await startMcpBridge({ manager: devices });
    const requests = Array.from({ length: 6 }, () => post('/v1/tap', { x: 0.1, y: 0.2 }));
    try {
      await vi.waitFor(() => expect(tap).toHaveBeenCalledOnce());
      const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), 800));
      expect((await Promise.race([post('/v1/remote/disable', {}), timeout]))?.status).toBe(200);
      expect((await Promise.race([...requests, timeout]))?.status).toBe(409);
    } finally {
      release();
      await Promise.all(requests);
    }
    expect(tap).toHaveBeenCalledTimes(5);
    expect((await post('/v1/tap', { x: 0.1, y: 0.2 })).status).toBe(200);
  });

  it('drops queued actions when a remote token is revoked', async () => {
    let release!: () => void;
    let valid = true;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const tap = vi.fn(() => blocked);
    const verifyRemoteToken = vi.fn((token: string) => token === 'remote-test' && valid);
    const devices = { ...manager, tap, verifyRemoteToken,
      remoteDisable: async () => { valid = false; return { enabled: false }; },
    } as unknown as DeviceManager;
    handle = await startMcpBridge({ manager: devices });
    const first = post('/v1/tap', { x: 0.1, y: 0.2 });
    await vi.waitFor(() => expect(tap).toHaveBeenCalledOnce());
    const queued = post('/v1/tap', { x: 0.1, y: 0.2 }, 'remote-test');
    try {
      await vi.waitFor(() => expect(verifyRemoteToken).toHaveReturnedWith(true));
      expect((await post('/v1/remote/disable', {})).status).toBe(200);
    } finally { release(); }
    await first;
    expect((await queued).status).toBe(401);
    expect(verifyRemoteToken).toHaveBeenCalledTimes(2);
    expect(verifyRemoteToken).toHaveLastReturnedWith(false);
    expect(tap).toHaveBeenCalledOnce();
  });

  it('allows only local clients to start a new safety run for a named phone', async () => {
    const beginVisionRun = vi.fn(async () => undefined);
    const devices = { ...manager, beginVisionRun, activeDeviceKey: () => 'demo-android:demo' } as unknown as DeviceManager;
    handle = await startMcpBridge({ manager: devices });
    const url = '/v1/automation/new-run';
    expect((await post(url, { deviceId: 'demo-android' }, 'remote-test')).status).toBe(403);
    expect((await post(url, {})).status).toBe(400);
    expect((await post(url, { deviceId: 'demo-android' })).status).toBe(200);
    expect(beginVisionRun).toHaveBeenCalledExactlyOnceWith('demo-android');
  });

  it('keeps target selection and tap together across concurrent requests', async () => {
    let selected = '';
    const taps: string[] = [];
    const devices = { ...manager,
      resolveTargetDevice: async (id: string) => {
        selected = id;
        await new Promise(resolve => setTimeout(resolve, 30));
      },
      tap: async () => { taps.push(selected); },
    } as unknown as DeviceManager;
    handle = await startMcpBridge({ manager: devices });
    const results = await Promise.all(['a', 'b'].map(deviceId => post('/v1/tap', { deviceId, x: 0.1, y: 0.2 })));
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(taps.sort()).toEqual(['a', 'b']);
  });
});
