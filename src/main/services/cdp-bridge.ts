import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type CdpSocketKind = 'chrome' | 'samsung' | 'webview' | 'other';

export interface CdpSocketInfo {
  name: string;
  remote: string;
  kind: CdpSocketKind;
}

export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
  description?: string;
  devtoolsFrontendUrl?: string;
}

export interface CdpConsoleEntry {
  level: 'error' | 'warning';
  text: string;
  url?: string;
  line?: number;
  timestamp: number;
}

export interface CdpExceptionEntry {
  text: string;
  url?: string;
  line?: number;
  column?: number;
  timestamp: number;
}

export interface CdpFailedRequest {
  requestId: string;
  url: string;
  method?: string;
  resourceType?: string;
  status?: number;
  statusText?: string;
  errorText?: string;
  canceled?: boolean;
  timestamp: number;
}

export interface CdpWebSocketRecord {
  requestId: string;
  url: string;
  status?: number;
  open: boolean;
  errors: string[];
  createdAt: number;
  closedAt?: number;
}

export interface CdpDomMetrics {
  url: string;
  title: string;
  readyState: string;
  innerWidth: number;
  innerHeight: number;
  scrollWidth: number;
  clientWidth: number;
  horizontalOverflow: boolean;
  displayModeStandalone: boolean;
  bodyTextLength: number;
}

export interface CdpDiagnostics {
  target: CdpTarget;
  socket: CdpSocketInfo;
  localPort: number;
  consoleErrors: CdpConsoleEntry[];
  consoleWarnings: CdpConsoleEntry[];
  exceptions: CdpExceptionEntry[];
  failedRequests: CdpFailedRequest[];
  canceledRequests: CdpFailedRequest[];
  webSockets: CdpWebSocketRecord[];
  requestCount: number;
}

export interface CdpWebSocketEvent {
  data?: unknown;
  message?: string;
}

export interface CdpWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: CdpWebSocketEvent) => void): void;
}

export interface CdpSessionLike {
  readonly target: CdpTarget;
  readonly socket: CdpSocketInfo;
  readonly localPort: number;
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  evaluate<T = unknown>(expression: string, awaitPromise?: boolean): Promise<T>;
  navigate(url: string): Promise<void>;
  domMetrics(): Promise<CdpDomMetrics>;
  snapshotDiagnostics(): CdpDiagnostics;
  clearDiagnostics(): void;
  close(): Promise<void>;
}

export interface CdpAdbTransport {
  listDevtoolsUnixSockets(serial: string): Promise<string>;
  forward(serial: string, localPort: number, remote: string): Promise<void>;
  removeForward(serial: string, localPort: number): Promise<void>;
}

export interface CdpConnectOptions {
  serial: string;
  transport: CdpAdbTransport;
  urlFilter?: string;
  socket?: string;
  targetId?: string;
  timeoutMs?: number;
  attachRetryMs?: number;
  fetchImpl?: typeof fetch;
  webSocketFactory?: (url: string) => CdpWebSocketLike;
  reservePort?: () => Promise<number>;
}

export interface CdpTargetListResult {
  socket: CdpSocketInfo;
  version: Record<string, unknown> | null;
  targets: CdpTarget[];
}

const SOCKET_PRIORITY: Record<CdpSocketKind, number> = {
  chrome: 0,
  webview: 1,
  samsung: 2,
  other: 3,
};

const MAX_LOG_ITEMS = 250;

function classifySocket(name: string): CdpSocketKind {
  if (/^chrome_devtools_remote/i.test(name)) return 'chrome';
  if (/webview_devtools_remote/i.test(name)) return 'webview';
  if (/terrace|sbrowser/i.test(name)) return 'samsung';
  return 'other';
}

export function parseDevtoolsSockets(unixProcOutput: string): CdpSocketInfo[] {
  const seen = new Set<string>();
  const matches = unixProcOutput.match(/@[A-Za-z0-9_.-]*devtools_remote[A-Za-z0-9_.-]*/g) ?? [];
  const sockets: CdpSocketInfo[] = [];
  for (const raw of matches) {
    const name = raw.slice(1);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    sockets.push({
      name,
      remote: `localabstract:${name}`,
      kind: classifySocket(name),
    });
  }
  sockets.sort((a, b) => {
    const diff = SOCKET_PRIORITY[a.kind] - SOCKET_PRIORITY[b.kind];
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
  return sockets;
}

export function normalizeDebuggerWsUrl(
  wsUrl: string | undefined,
  targetId: string,
  localPort: number,
): string {
  const fallback = `ws://127.0.0.1:${localPort}/devtools/page/${encodeURIComponent(targetId)}`;
  if (!wsUrl) return fallback;
  try {
    const parsed = new URL(wsUrl);
    parsed.protocol = 'ws:';
    parsed.hostname = '127.0.0.1';
    parsed.port = String(localPort);
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = `/devtools/page/${encodeURIComponent(targetId)}`;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

export function selectCdpTarget(targets: CdpTarget[], urlFilter?: string): CdpTarget | null {
  const pages = targets.filter((t) => t && t.type === 'page');
  if (pages.length === 0) return null;

  if (urlFilter && urlFilter.trim()) {
    const needle = urlFilter.trim().toLowerCase();
    const matched = pages.find((t) => {
      const url = (t.url || '').toLowerCase();
      const title = (t.title || '').toLowerCase();
      return url.includes(needle) || title.includes(needle);
    });
    if (matched) return matched;
    try {
      const re = new RegExp(urlFilter.trim(), 'i');
      const regexMatched = pages.find((t) => re.test(t.url || '') || re.test(t.title || ''));
      if (regexMatched) return regexMatched;
    } catch {
      // treat invalid regex characters strictly as substring search
    }
    return null;
  }

  return (
    pages.find(
      (t) =>
        t.url &&
        !t.url.startsWith('chrome://') &&
        !t.url.startsWith('chrome-native://') &&
        !t.url.startsWith('about:blank'),
    ) ?? pages[0]
  );
}

export async function reserveLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to reserve local port.')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function defaultAdbPath(): string {
  const candidates = [
    process.env.ADB_PATH,
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
    join(homedir(), 'Android/Sdk/platform-tools/adb'),
    '/usr/bin/adb',
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? 'adb';
}

export function createExecAdbCdpTransport(adbPath?: string): CdpAdbTransport {
  const bin = adbPath?.trim() || defaultAdbPath();
  const runText = (args: string[], timeoutMs = 10_000): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(String(stderr || err.message)));
          return;
        }
        resolve(String(stdout).replace(/\r\n/g, '\n'));
      });
    });

  return {
    async listDevtoolsUnixSockets(serial: string): Promise<string> {
      return await runText(['-s', serial, 'shell', 'grep -a devtools /proc/net/unix 2>/dev/null || true']);
    },
    async forward(serial: string, localPort: number, remote: string): Promise<void> {
      await runText(['-s', serial, 'forward', `tcp:${localPort}`, remote]);
    },
    async removeForward(serial: string, localPort: number): Promise<void> {
      try {
        await runText(['-s', serial, 'forward', '--remove', `tcp:${localPort}`], 8_000);
      } catch {
        // Ignore cleanup errors if the forward already expired.
      }
    },
  };
}

function pushBounded<T>(arr: T[], item: T): void {
  if (arr.length >= MAX_LOG_ITEMS) arr.shift();
  arr.push(item);
}

function formatRemoteObjectArgs(args: unknown): string {
  if (!Array.isArray(args)) return '';
  return args
    .map((arg) => {
      if (!arg || typeof arg !== 'object') return String(arg ?? '');
      const rec = arg as Record<string, unknown>;
      if (rec.value !== undefined) return typeof rec.value === 'string' ? rec.value : JSON.stringify(rec.value);
      if (typeof rec.description === 'string') return rec.description;
      if (typeof rec.type === 'string') return `[${rec.type}]`;
      return '';
    })
    .filter(Boolean)
    .join(' ');
}

export interface CdpSessionOptions {
  wsUrl: string;
  target: CdpTarget;
  socket: CdpSocketInfo;
  localPort: number;
  timeoutMs?: number;
  webSocketFactory?: (url: string) => CdpWebSocketLike;
  onClose?: () => Promise<void> | void;
}

export class CdpSession implements CdpSessionLike {
  readonly target: CdpTarget;
  readonly socket: CdpSocketInfo;
  readonly localPort: number;

  private readonly wsUrl: string;
  private readonly timeoutMs: number;
  private readonly webSocketFactory: (url: string) => CdpWebSocketLike;
  private readonly onClose?: () => Promise<void> | void;

  private ws: CdpWebSocketLike | null = null;
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private closed = false;

  private consoleErrors: CdpConsoleEntry[] = [];
  private consoleWarnings: CdpConsoleEntry[] = [];
  private exceptions: CdpExceptionEntry[] = [];
  private failedRequests: CdpFailedRequest[] = [];
  private canceledRequests: CdpFailedRequest[] = [];
  private readonly requests = new Map<string, { url: string; method?: string; resourceType?: string }>();
  private readonly webSockets = new Map<string, CdpWebSocketRecord>();
  private requestCount = 0;

  constructor(options: CdpSessionOptions) {
    this.wsUrl = options.wsUrl;
    this.target = options.target;
    this.socket = options.socket;
    this.localPort = options.localPort;
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.webSocketFactory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as CdpWebSocketLike);
    this.onClose = options.onClose;
  }

  async attach(): Promise<void> {
    if (this.ws) return;
    const ws = this.webSocketFactory(this.wsUrl);
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Timed out connecting to CDP target ${this.target.id} at ${this.wsUrl}`));
      }, this.timeoutMs);

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      if (ws.readyState === 1) {
        finish();
      } else {
        ws.addEventListener('open', () => finish());
        ws.addEventListener('error', (ev) => finish(new Error(ev.message || 'CDP WebSocket connection error')));
      }

      ws.addEventListener('message', (event) => {
        this.handleMessage(String(event.data ?? ''));
      });

      ws.addEventListener('close', () => {
        if (!settled) finish(new Error('CDP WebSocket closed before open'));
        this.rejectAllPending(new Error('CDP WebSocket closed'));
      });
    });

    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Network.enable');
    await this.send('Page.enable').catch(() => undefined);
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as Record<string, unknown>;
        entry.reject(new Error(typeof errObj.message === 'string' ? errObj.message : JSON.stringify(errObj)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (typeof msg.method !== 'string') return;
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
    this.handleEvent(msg.method, params);
  }

  private handleEvent(method: string, params: Record<string, unknown>): void {
    const now = Date.now();
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        const type = String(params.type ?? '');
        if (type === 'error' || type === 'assert') {
          const text = formatRemoteObjectArgs(params.args) || `console.${type}`;
          const frames = (params.stackTrace as { callFrames?: Array<{ url?: string; lineNumber?: number }> } | undefined)?.callFrames;
          pushBounded(this.consoleErrors, {
            level: 'error',
            text,
            url: frames?.[0]?.url,
            line: frames?.[0]?.lineNumber,
            timestamp: now,
          });
        } else if (type === 'warning') {
          const text = formatRemoteObjectArgs(params.args) || 'console.warn';
          pushBounded(this.consoleWarnings, { level: 'warning', text, timestamp: now });
        }
        break;
      }
      case 'Runtime.exceptionThrown': {
        const details = (params.exceptionDetails ?? {}) as {
          text?: string;
          url?: string;
          lineNumber?: number;
          columnNumber?: number;
          exception?: { description?: string; value?: unknown };
        };
        const text =
          details.exception?.description ||
          (details.exception?.value !== undefined ? String(details.exception.value) : '') ||
          details.text ||
          'Uncaught exception';
        pushBounded(this.exceptions, {
          text,
          url: details.url,
          line: details.lineNumber,
          column: details.columnNumber,
          timestamp: now,
        });
        break;
      }
      case 'Log.entryAdded': {
        const entry = (params.entry ?? {}) as { level?: string; text?: string; url?: string; lineNumber?: number };
        if (entry.level === 'error') {
          pushBounded(this.consoleErrors, {
            level: 'error',
            text: entry.text || 'Log error',
            url: entry.url,
            line: entry.lineNumber,
            timestamp: now,
          });
        } else if (entry.level === 'warning') {
          pushBounded(this.consoleWarnings, {
            level: 'warning',
            text: entry.text || 'Log warning',
            url: entry.url,
            line: entry.lineNumber,
            timestamp: now,
          });
        }
        break;
      }
      case 'Network.requestWillBeSent': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const request = (params.request ?? {}) as { url?: string; method?: string };
        if (requestId && request.url) {
          this.requestCount += 1;
          this.requests.set(requestId, {
            url: request.url,
            method: request.method,
            resourceType: typeof params.type === 'string' ? params.type : undefined,
          });
        }
        break;
      }
      case 'Network.responseReceived': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const response = (params.response ?? {}) as { url?: string; status?: number; statusText?: string };
        const status = Number(response.status ?? 0);
        const meta = this.requests.get(requestId);
        if (status >= 400) {
          pushBounded(this.failedRequests, {
            requestId,
            url: response.url || meta?.url || '',
            method: meta?.method,
            resourceType: meta?.resourceType ?? (typeof params.type === 'string' ? params.type : undefined),
            status,
            statusText: response.statusText,
            timestamp: now,
          });
        }
        break;
      }
      case 'Network.loadingFailed': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const meta = this.requests.get(requestId);
        const canceled = Boolean(params.canceled);
        const item: CdpFailedRequest = {
          requestId,
          url: meta?.url || '',
          method: meta?.method,
          resourceType: meta?.resourceType ?? (typeof params.type === 'string' ? params.type : undefined),
          errorText: typeof params.errorText === 'string' ? params.errorText : 'Failed',
          canceled,
          timestamp: now,
        };
        if (canceled) pushBounded(this.canceledRequests, item);
        else pushBounded(this.failedRequests, item);
        break;
      }
      case 'Network.webSocketCreated': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const url = typeof params.url === 'string' ? params.url : '';
        if (requestId) {
          this.webSockets.set(requestId, {
            requestId,
            url,
            open: true,
            errors: [],
            createdAt: now,
          });
        }
        break;
      }
      case 'Network.webSocketHandshakeResponseReceived': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const rec = this.webSockets.get(requestId);
        const response = (params.response ?? {}) as { status?: number };
        if (rec && typeof response.status === 'number') rec.status = response.status;
        break;
      }
      case 'Network.webSocketClosed': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const rec = this.webSockets.get(requestId);
        if (rec) {
          rec.open = false;
          rec.closedAt = now;
        }
        break;
      }
      case 'Network.webSocketFrameError': {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const rec = this.webSockets.get(requestId);
        const errorMessage = typeof params.errorMessage === 'string' ? params.errorMessage : 'WebSocket frame error';
        if (rec) rec.errors.push(errorMessage);
        break;
      }
      default:
        break;
    }
  }

  async send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.ws || this.ws.readyState !== 1) {
      throw new Error(`CDP session is not connected (${method}).`);
    }
    const id = ++this.nextId;
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out after ${this.timeoutMs}ms: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = unknown>(expression: string, awaitPromise = true): Promise<T> {
    const response = await this.send<{
      result?: { type?: string; value?: T; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string; value?: unknown } };
    }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    if (response.exceptionDetails) {
      const msg =
        response.exceptionDetails.exception?.description ||
        (response.exceptionDetails.exception?.value !== undefined
          ? String(response.exceptionDetails.exception.value)
          : '') ||
        response.exceptionDetails.text ||
        'CDP evaluation failed';
      throw new Error(msg);
    }
    return response.result?.value as T;
  }

  async navigate(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
  }

  async domMetrics(): Promise<CdpDomMetrics> {
    return await this.evaluate<CdpDomMetrics>(
      `(() => {
        const de = document.documentElement;
        const scrollWidth = de ? de.scrollWidth : 0;
        const clientWidth = de ? de.clientWidth : 0;
        const standalone = Boolean(
          window.matchMedia &&
          (window.matchMedia('(display-mode: standalone)').matches ||
            window.matchMedia('(display-mode: minimal-ui)').matches ||
            window.matchMedia('(display-mode: fullscreen)').matches)
        );
        return {
          url: location.href,
          title: document.title || '',
          readyState: document.readyState || '',
          innerWidth: window.innerWidth || 0,
          innerHeight: window.innerHeight || 0,
          scrollWidth,
          clientWidth,
          horizontalOverflow: scrollWidth > clientWidth + 1,
          displayModeStandalone: standalone,
          bodyTextLength: document.body && document.body.innerText ? document.body.innerText.trim().length : 0,
        };
      })()`,
      false,
    );
  }

  snapshotDiagnostics(): CdpDiagnostics {
    return {
      target: { ...this.target },
      socket: { ...this.socket },
      localPort: this.localPort,
      consoleErrors: [...this.consoleErrors],
      consoleWarnings: [...this.consoleWarnings],
      exceptions: [...this.exceptions],
      failedRequests: [...this.failedRequests],
      canceledRequests: [...this.canceledRequests],
      webSockets: [...this.webSockets.values()].map((ws) => ({ ...ws, errors: [...ws.errors] })),
      requestCount: this.requestCount,
    };
  }

  clearDiagnostics(): void {
    this.consoleErrors = [];
    this.consoleWarnings = [];
    this.exceptions = [];
    this.failedRequests = [];
    this.canceledRequests = [];
    this.requests.clear();
    this.webSockets.clear();
    this.requestCount = 0;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAllPending(new Error('CDP session closed'));
    try {
      this.ws?.close();
    } catch {
      // ignore close errors
    }
    this.ws = null;
    if (this.onClose) {
      await this.onClose();
    }
  }
}

async function resolveSocketInfo(options: CdpConnectOptions): Promise<CdpSocketInfo> {
  if (options.socket && options.socket.trim()) {
    const clean = options.socket.trim().replace(/^@/, '').replace(/^localabstract:/, '');
    return {
      name: clean,
      remote: `localabstract:${clean}`,
      kind: classifySocket(clean),
    };
  }
  const raw = await options.transport.listDevtoolsUnixSockets(options.serial);
  const sockets = parseDevtoolsSockets(raw);
  if (sockets.length === 0) {
    throw new Error(
      `No DevTools UNIX socket found on ${options.serial}. Open Chrome or a debuggable WebView/WebAPK first.`,
    );
  }
  return sockets[0];
}

async function fetchJson<T>(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<T> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return (await res.json()) as T;
}

export async function listAndroidCdpTargets(options: CdpConnectOptions): Promise<CdpTargetListResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const socket = await resolveSocketInfo(options);
  const localPort = options.reservePort ? await options.reservePort() : await reserveLoopbackPort();
  await options.transport.forward(options.serial, localPort, socket.remote);
  try {
    const [targets, version] = await Promise.all([
      fetchJson<CdpTarget[]>(`http://127.0.0.1:${localPort}/json/list`, fetchImpl, timeoutMs),
      fetchJson<Record<string, unknown>>(`http://127.0.0.1:${localPort}/json/version`, fetchImpl, timeoutMs).catch(
        () => null,
      ),
    ]);
    return { socket, version, targets };
  } finally {
    await options.transport.removeForward(options.serial, localPort);
  }
}

export async function connectAndroidCdp(options: CdpConnectOptions): Promise<CdpSession> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const attachRetryMs = options.attachRetryMs ?? 3_500;
  const socket = await resolveSocketInfo(options);
  const localPort = options.reservePort ? await options.reservePort() : await reserveLoopbackPort();

  await options.transport.forward(options.serial, localPort, socket.remote);
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await options.transport.removeForward(options.serial, localPort);
  };

  try {
    const deadline = Date.now() + attachRetryMs;
    let chosen: CdpTarget | null = null;
    let lastTargets: CdpTarget[] = [];

    while (true) {
      lastTargets = await fetchJson<CdpTarget[]>(
        `http://127.0.0.1:${localPort}/json/list`,
        fetchImpl,
        Math.min(timeoutMs, 5_000),
      );
      if (options.targetId) {
        chosen = lastTargets.find((t) => t.id === options.targetId) ?? null;
      } else {
        chosen = selectCdpTarget(lastTargets, options.urlFilter);
      }
      if (chosen) break;
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    if (!chosen) {
      const available = lastTargets.map((t) => `${t.type}:${t.url || t.title}`).join(', ') || 'none';
      throw new Error(
        `No matching CDP page target found (${options.urlFilter || options.targetId || 'any'}). Available: ${available}`,
      );
    }

    const wsUrl = normalizeDebuggerWsUrl(chosen.webSocketDebuggerUrl, chosen.id, localPort);
    const session = new CdpSession({
      wsUrl,
      target: chosen,
      socket,
      localPort,
      timeoutMs,
      webSocketFactory: options.webSocketFactory,
      onClose: cleanup,
    });
    await session.attach();
    return session;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
