import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { RemoteBridgeStatus } from '../../shared/types';

export type RemoteExec = (
  file: string,
  args: string[],
  timeoutMs?: number,
) => Promise<{ stdout: string; stderr: string }>;

const TAILSCALE_CANDIDATES = [
  process.env.PHONEEXPLORER_TAILSCALE_BIN,
  '/opt/homebrew/bin/tailscale',
  '/usr/local/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  'tailscale',
].filter((candidate): candidate is string => Boolean(candidate));

const DEFAULT_HTTPS_PORT = 8443;
const DEFAULT_TTL_HOURS = 24;
const MIN_HTTPS_PORT = 443;
const MAX_HTTPS_PORT = 65_535;
const MIN_TTL_HOURS = 1;
const MAX_TTL_HOURS = 168;

function defaultExec(
  file: string,
  args: string[],
  timeoutMs = 10_000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }
      resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

function clampPort(value: number | undefined): number {
  if (value === undefined) return DEFAULT_HTTPS_PORT;
  if (!Number.isInteger(value) || value < MIN_HTTPS_PORT || value > MAX_HTTPS_PORT) {
    throw new Error(`httpsPort must be an integer between ${MIN_HTTPS_PORT} and ${MAX_HTTPS_PORT}.`);
  }
  return value;
}

function clampTtlHours(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TTL_HOURS;
  if (!Number.isFinite(value) || value < MIN_TTL_HOURS || value > MAX_TTL_HOURS) {
    throw new Error(`ttlHours must be a number between ${MIN_TTL_HOURS} and ${MAX_TTL_HOURS}.`);
  }
  return value;
}

export interface TailscaleProbe {
  installed: boolean;
  connected: boolean;
  dnsName: string | null;
  error?: string;
}

/**
 * Exposes the loopback-only PhoneExplorer bridge over private Tailscale HTTPS
 * using `tailscale serve` and short-lived bearer tokens. Never binds 0.0.0.0.
 */
export class RemoteBridgeService {
  private readonly exec: RemoteExec;
  private readonly now: () => number;
  private readonly explicitBin?: string;
  private bridgePort = 0;
  private enabled = false;
  private httpsPort = DEFAULT_HTTPS_PORT;
  private token: string | null = null;
  private expiresAt: number | null = null;

  constructor(options: { exec?: RemoteExec; now?: () => number; tailscaleBin?: string } = {}) {
    this.exec = options.exec ?? defaultExec;
    this.now = options.now ?? (() => Date.now());
    this.explicitBin = options.tailscaleBin;
  }

  setBridgePort(port: number): void {
    this.bridgePort = port;
  }

  resolveTailscaleBin(): string | null {
    if (this.explicitBin) return this.explicitBin;
    for (const candidate of TAILSCALE_CANDIDATES) {
      if (candidate === 'tailscale' || existsSync(candidate)) return candidate;
    }
    return null;
  }

  private isTokenActive(): boolean {
    return Boolean(this.token && this.expiresAt !== null && this.now() < this.expiresAt);
  }

  verifyToken(supplied: string): boolean {
    if (!this.enabled || !supplied || !this.token || !this.isTokenActive()) return false;
    const expected = Buffer.from(this.token, 'utf8');
    const actual = Buffer.from(supplied, 'utf8');
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  }

  async probeTailscale(): Promise<TailscaleProbe> {
    const bin = this.resolveTailscaleBin();
    if (!bin) {
      return {
        installed: false,
        connected: false,
        dnsName: null,
        error: 'Tailscale CLI was not found on this machine.',
      };
    }
    try {
      const { stdout } = await this.exec(bin, ['status', '--json'], 8_000);
      const parsed = JSON.parse(stdout) as {
        BackendState?: string;
        Self?: { DNSName?: string; Online?: boolean };
      };
      const rawDns = parsed.Self?.DNSName?.trim() ?? '';
      const dnsName = rawDns ? rawDns.replace(/\.+$/, '') : null;
      const connected = parsed.BackendState === 'Running' && Boolean(dnsName);
      return {
        installed: true,
        connected,
        dnsName,
        ...(connected ? {} : { error: `Tailscale state is ${parsed.BackendState ?? 'Stopped'}.` }),
      };
    } catch (error) {
      return {
        installed: false,
        connected: false,
        dnsName: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private buildStatus(probe: TailscaleProbe, overrideError?: string): RemoteBridgeStatus {
    const activeToken = this.isTokenActive() ? this.token : null;
    const activeExpiry = this.isTokenActive() ? this.expiresAt : null;
    const url =
      this.enabled && probe.connected && probe.dnsName
        ? this.httpsPort === 443
          ? `https://${probe.dnsName}`
          : `https://${probe.dnsName}:${this.httpsPort}`
        : null;
    return {
      tailscaleInstalled: probe.installed,
      tailscaleConnected: probe.connected,
      dnsName: probe.dnsName,
      enabled: this.enabled,
      httpsPort: this.httpsPort,
      url,
      mcpUrl: url ? `${url}/mcp` : null,
      token: this.enabled ? activeToken : null,
      expiresAt: this.enabled ? activeExpiry : null,
      ...(overrideError || probe.error ? { error: overrideError ?? probe.error } : {}),
    };
  }

  async status(): Promise<RemoteBridgeStatus> {
    const probe = await this.probeTailscale();
    return this.buildStatus(probe);
  }

  async enable(options: { httpsPort?: number; ttlHours?: number; bridgePort?: number } = {}): Promise<RemoteBridgeStatus> {
    const localPort = options.bridgePort ?? this.bridgePort;
    if (!Number.isInteger(localPort) || localPort <= 0) {
      throw new Error('Local PhoneExplorer bridge is not listening yet.');
    }
    const httpsPort = clampPort(options.httpsPort);
    const ttlHours = clampTtlHours(options.ttlHours);
    const probe = await this.probeTailscale();
    if (!probe.installed) {
      throw new Error(probe.error || 'Tailscale CLI is not installed.');
    }
    if (!probe.connected || !probe.dnsName) {
      throw new Error(probe.error || 'Tailscale is not connected to a tailnet.');
    }
    const bin = this.resolveTailscaleBin()!;
    await this.exec(
      bin,
      ['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${localPort}`],
      10_000,
    );
    this.httpsPort = httpsPort;
    this.enabled = true;
    this.token = randomBytes(32).toString('hex');
    this.expiresAt = this.now() + Math.round(ttlHours * 3_600_000);
    return this.buildStatus(probe);
  }

  async disable(): Promise<RemoteBridgeStatus> {
    const bin = this.resolveTailscaleBin();
    const port = this.httpsPort;
    this.enabled = false;
    this.token = null;
    this.expiresAt = null;
    if (bin) {
      await this.exec(bin, ['serve', `--https=${port}`, 'off'], 10_000).catch(() => undefined);
    }
    const probe = await this.probeTailscale();
    return this.buildStatus(probe);
  }

  async rotateToken(ttlHours?: number): Promise<RemoteBridgeStatus> {
    if (!this.enabled) {
      throw new Error('Remote Tailscale bridge is disabled. Enable it first.');
    }
    const ttl = clampTtlHours(ttlHours);
    this.token = randomBytes(32).toString('hex');
    this.expiresAt = this.now() + Math.round(ttl * 3_600_000);
    return await this.status();
  }
}
