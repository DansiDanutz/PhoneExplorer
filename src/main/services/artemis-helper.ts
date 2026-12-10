import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ArtemisHelperStatus } from '../../shared/types';
import type { AdbClient } from './adb';

export const HELPER_PACKAGE_NAME = 'com.artemis.helper';
export const HELPER_SERVICE_NAME = `${HELPER_PACKAGE_NAME}/.ArtemisAccessibilityService`;
export const HELPER_TOKEN_RECEIVER = `${HELPER_PACKAGE_NAME}/.TokenReceiver`;
export const HELPER_TOKEN_ACTION = `${HELPER_PACKAGE_NAME}.SET_TOKEN`;
export const HELPER_DEVICE_PORT = 18888;
export const HELPER_TOKEN_HEADER = 'X-Artemis-Token';

const TOKEN_RE = /^[0-9a-f]{32,128}$/;

interface HelperSession {
  localPort: number;
  ownsForward: boolean;
}

interface PingPayload {
  success?: boolean;
  version_code?: number;
  protocol_version?: number;
  token_set?: boolean;
}

export interface ArtemisHelperSnapshot {
  xml: string;
  screenshotBase64?: string;
  width?: number;
  height?: number;
}

export interface ArtemisHelperOptions {
  tokenPath?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Client for the on-device Artemis Accessibility Helper (`com.artemis.helper`).
 *
 * Talks to the helper's loopback HTTP server over `adb forward` using the shared
 * per-host session token, avoiding `uiautomator dump` (~2.6s) and preventing
 * `UiAutomation` connections from suppressing accessibility services.
 */
export class ArtemisHelperClient {
  private readonly tokenPath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sessions = new Map<string, HelperSession>();
  private token: string | null = null;

  constructor(
    private readonly adb: Pick<AdbClient, 'run' | 'text'>,
    options: ArtemisHelperOptions = {},
  ) {
    this.tokenPath =
      options.tokenPath ?? join(tmpdir(), 'artemis', 'helper-token', 'session.token');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Return the per-host secret shared with the ARTEMIS CLI/daemon. */
  async hostToken(): Promise<string> {
    if (this.token) return this.token;
    try {
      const existing = (await fs.readFile(this.tokenPath, 'utf8')).trim();
      if (TOKEN_RE.test(existing)) {
        this.token = existing;
        return existing;
      }
    } catch {
      // Token does not exist yet; create one below.
    }
    const generated = randomBytes(24).toString('hex');
    try {
      await fs.mkdir(dirname(this.tokenPath), { recursive: true });
      await fs.writeFile(this.tokenPath, generated, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Keep an in-memory token even if the temp directory is read-only.
    }
    this.token = generated;
    return generated;
  }

  /** Deliver the shared host token to the helper's adb-protected broadcast receiver. */
  async pushToken(serial: string): Promise<boolean> {
    const token = await this.hostToken();
    try {
      const out = await this.adb.text(
        serial,
        [
          'shell',
          'am',
          'broadcast',
          '-n',
          HELPER_TOKEN_RECEIVER,
          '-a',
          HELPER_TOKEN_ACTION,
          '--es',
          'token',
          token,
        ],
        8_000,
      );
      return /Broadcast completed/i.test(out);
    } catch {
      return false;
    }
  }

  /** Inspect installation, accessibility-service binding, and loopback /ping reachability. */
  async status(serial: string): Promise<ArtemisHelperStatus> {
    const [pkgOut, enabledOut, existingPort] = await Promise.all([
      this.adb.text(serial, ['shell', 'dumpsys', 'package', HELPER_PACKAGE_NAME], 8_000).catch(() => ''),
      this.adb
        .text(serial, ['shell', 'settings', 'get', 'secure', 'enabled_accessibility_services'], 6_000)
        .catch(() => ''),
      this.existingForward(serial),
    ]);

    const installed = Boolean(pkgOut) && !/Unable to find package/i.test(pkgOut) && /versionCode=\d+/.test(pkgOut);
    const versionMatch = /versionCode=(\d+)/.exec(pkgOut);
    const versionCode = versionMatch ? Number(versionMatch[1]) : null;
    const services = enabledOut
      .trim()
      .split(':')
      .map((entry) => entry.trim())
      .filter((entry) => entry && entry !== 'null');
    const enabled = installed && services.includes(HELPER_SERVICE_NAME);

    const session = this.sessions.get(serial);
    let port = session?.localPort ?? existingPort;
    let probeForwardPort: number | null = null;
    if (port === null && installed && enabled) {
      probeForwardPort = await this.createForward(serial).catch(() => null);
      port = probeForwardPort;
    }

    let ping: PingPayload | null = null;
    try {
      if (port !== null) {
        ping = await this.pingPort(port);
      }
    } finally {
      if (probeForwardPort !== null) {
        await this.removeForward(serial, probeForwardPort);
      }
    }

    return {
      installed,
      enabled,
      reachable: Boolean(ping?.success),
      versionCode: typeof ping?.version_code === 'number' ? ping.version_code : versionCode,
      protocolVersion: typeof ping?.protocol_version === 'number' ? ping.protocol_version : null,
      localPort: session?.localPort ?? existingPort,
    };
  }

  /** Fast UI hierarchy XML dump; returns `null` when unavailable so callers can fall back. */
  async dumpXml(serial: string, timeoutMs = 4_500): Promise<string | null> {
    try {
      const response = await this.request(serial, '/dump_xml', timeoutMs);
      if (!response || !response.ok) return null;
      const xml = await response.text();
      return /<hierarchy[\s>]/.test(xml) ? xml : null;
    } catch {
      return null;
    }
  }

  /** Atomic XML + screenshot snapshot over the helper HTTP API, or `null` when unavailable. */
  async snapshot(serial: string, timeoutMs = 5_000): Promise<ArtemisHelperSnapshot | null> {
    try {
      const response = await this.request(serial, '/snapshot?fields=xml', timeoutMs);
      if (!response || !response.ok) return null;
      const payload = (await response.json()) as {
        success?: boolean;
        xml?: unknown;
        screenshot_base64?: unknown;
        has_screenshot?: unknown;
        width?: unknown;
        height?: unknown;
      };
      if (payload.success === false || typeof payload.xml !== 'string' || !/<hierarchy[\s>]/.test(payload.xml)) {
        return null;
      }
      return {
        xml: payload.xml,
        screenshotBase64:
          payload.has_screenshot === true && typeof payload.screenshot_base64 === 'string'
            ? payload.screenshot_base64
            : undefined,
        width: typeof payload.width === 'number' ? payload.width : undefined,
        height: typeof payload.height === 'number' ? payload.height : undefined,
      };
    } catch {
      return null;
    }
  }

  /** Remove any `adb forward` tunnels created by this client. */
  async dispose(): Promise<void> {
    const entries = [...this.sessions.entries()];
    this.sessions.clear();
    await Promise.all(
      entries
        .filter(([, session]) => session.ownsForward)
        .map(([serial, session]) => this.removeForward(serial, session.localPort)),
    );
  }

  private async request(serial: string, path: string, timeoutMs: number): Promise<Response | null> {
    let session = await this.ensureSession(serial);
    if (!session) return null;

    try {
      return await this.fetchWithTokenRetry(serial, session.localPort, path, timeoutMs);
    } catch {
      await this.evictSession(serial);
      session = await this.ensureSession(serial);
      if (!session) return null;
      return await this.fetchWithTokenRetry(serial, session.localPort, path, timeoutMs).catch(() => null);
    }
  }

  private async fetchWithTokenRetry(
    serial: string,
    localPort: number,
    path: string,
    timeoutMs: number,
  ): Promise<Response> {
    const send = async (): Promise<Response> => {
      const token = await this.hostToken();
      return await this.fetchImpl(`http://127.0.0.1:${localPort}${path}`, {
        headers: { [HELPER_TOKEN_HEADER]: token },
        signal: AbortSignal.timeout(timeoutMs),
      });
    };
    const first = await send();
    if (first.status !== 401) return first;
    const pushed = await this.pushToken(serial);
    if (!pushed) return first;
    return await send();
  }

  private async ensureSession(serial: string): Promise<HelperSession | null> {
    const cached = this.sessions.get(serial);
    if (cached) return cached;

    const existingPort = await this.existingForward(serial);
    if (existingPort !== null) {
      const reused: HelperSession = { localPort: existingPort, ownsForward: false };
      this.sessions.set(serial, reused);
      return reused;
    }

    try {
      const localPort = await this.createForward(serial);
      const created: HelperSession = { localPort, ownsForward: true };
      this.sessions.set(serial, created);
      return created;
    } catch {
      return null;
    }
  }

  private async evictSession(serial: string): Promise<void> {
    const current = this.sessions.get(serial);
    this.sessions.delete(serial);
    if (current?.ownsForward) {
      await this.removeForward(serial, current.localPort);
    }
  }

  private async existingForward(serial: string): Promise<number | null> {
    try {
      const res = await this.adb.run(['forward', '--list'], 6_000);
      const out = res.stdout.toString('utf8');
      for (const line of out.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length !== 3 || parts[0] !== serial) continue;
        if (parts[2] !== `tcp:${HELPER_DEVICE_PORT}` || !parts[1].startsWith('tcp:')) continue;
        const port = Number(parts[1].slice(4));
        if (Number.isInteger(port) && port > 0) return port;
      }
    } catch {
      // Ignore adb forward list errors.
    }
    return null;
  }

  private async createForward(serial: string): Promise<number> {
    const res = await this.adb.run(
      ['-s', serial, 'forward', 'tcp:0', `tcp:${HELPER_DEVICE_PORT}`],
      6_000,
    );
    const port = Number(res.stdout.toString('utf8').trim());
    if (!Number.isInteger(port) || port <= 0) {
      throw new Error(`Invalid adb forward port returned for ${serial}.`);
    }
    return port;
  }

  private async removeForward(serial: string, localPort: number): Promise<void> {
    await this.adb.run(['-s', serial, 'forward', '--remove', `tcp:${localPort}`], 4_000).catch(() => undefined);
  }

  private async pingPort(localPort: number): Promise<PingPayload | null> {
    try {
      const response = await this.fetchImpl(`http://127.0.0.1:${localPort}/ping`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as PingPayload;
      return data && data.success ? data : null;
    } catch {
      return null;
    }
  }
}
