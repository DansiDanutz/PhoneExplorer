import { describe, expect, it } from 'vitest';
import {
  connectAndroidCdp,
  listAndroidCdpTargets,
  normalizeDebuggerWsUrl,
  parseDevtoolsSockets,
  selectCdpTarget,
  type CdpAdbTransport,
  type CdpTarget,
  type CdpWebSocketEvent,
  type CdpWebSocketLike,
} from '../cdp-bridge';

class MockWebSocket implements CdpWebSocketLike {
  readyState = 1;
  sent: string[] = [];
  closed = false;
  private listeners = new Map<string, Array<(event: CdpWebSocketEvent) => void>>();

  constructor(private readonly onSend?: (msg: { id: number; method: string; params?: Record<string, unknown> }, ws: MockWebSocket) => void) {}

  addEventListener(type: string, listener: (event: CdpWebSocketEvent) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }

  emit(type: string, event: CdpWebSocketEvent): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  send(raw: string): void {
    this.sent.push(raw);
    const parsed = JSON.parse(raw) as { id: number; method: string; params?: Record<string, unknown> };
    if (this.onSend) {
      this.onSend(parsed, this);
    } else {
      queueMicrotask(() => {
        this.emit('message', { data: JSON.stringify({ id: parsed.id, result: {} }) });
      });
    }
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit('close', {});
  }
}

describe('cdp-bridge helpers', () => {
  it('parses and sorts devtools UNIX sockets cleanly', () => {
    const raw = [
      '00000000: 00000002 00000000 00010000 0001 01 37215914 @Terrace_devtools_remote',
      '00000000: 00000002 00000000 00010000 0001 01 36063629 @chrome_devtools_remote',
      '00000000: 00000002 00000000 00010000 0001 01 36063630 @chrome_devtools_remote',
      '00000000: 00000002 00000000 00010000 0001 01 39991111 @webview_devtools_remote_9123',
    ].join('\n');

    expect(parseDevtoolsSockets(raw)).toEqual([
      { name: 'chrome_devtools_remote', remote: 'localabstract:chrome_devtools_remote', kind: 'chrome' },
      { name: 'webview_devtools_remote_9123', remote: 'localabstract:webview_devtools_remote_9123', kind: 'webview' },
      { name: 'Terrace_devtools_remote', remote: 'localabstract:Terrace_devtools_remote', kind: 'samsung' },
    ]);
  });

  it('rewrites Android debugger WebSocket URLs to the forwarded loopback port', () => {
    expect(normalizeDebuggerWsUrl('ws://localhost/devtools/page/XYZ', 'XYZ', 45123)).toBe(
      'ws://127.0.0.1:45123/devtools/page/XYZ',
    );
    expect(normalizeDebuggerWsUrl(undefined, 'TARGET-1', 50111)).toBe(
      'ws://127.0.0.1:50111/devtools/page/TARGET-1',
    );
  });

  it('selects matching page targets or ignores chrome:// pages when unfiltered', () => {
    const targets: CdpTarget[] = [
      { id: 'sw', type: 'service_worker', title: 'sw', url: 'https://openplayers.live/sw.js' },
      { id: 'nt', type: 'page', title: 'New Tab', url: 'chrome://newtab/' },
      { id: 'op', type: 'page', title: 'OpenPlayers', url: 'https://openplayers.live/#/tournaments' },
    ];
    expect(selectCdpTarget(targets, 'openplayers.live')?.id).toBe('op');
    expect(selectCdpTarget(targets)?.id).toBe('op');
    expect(selectCdpTarget(targets, 'missing.example.com')).toBeNull();
  });
});

describe('connectAndroidCdp lifecycle & diagnostics', () => {
  it('forwards socket, records console/network/WebSocket events, and removes forward on close', async () => {
    const calls: string[] = [];
    const transport: CdpAdbTransport = {
      async listDevtoolsUnixSockets() {
        return '00000000: 00000002 00000000 00010000 0001 01 123 @chrome_devtools_remote';
      },
      async forward(serial, localPort, remote) {
        calls.push(`forward:${serial}:${localPort}:${remote}`);
      },
      async removeForward(serial, localPort) {
        calls.push(`remove:${serial}:${localPort}`);
      },
    };

    let wsInstance: MockWebSocket | null = null;
    const session = await connectAndroidCdp({
      serial: 'R3CX20LQRAX',
      transport,
      urlFilter: 'openplayers.live',
      reservePort: async () => 49200,
      fetchImpl: (async () =>
        ({
          ok: true,
          json: async () => [
            {
              id: 'PAGE1',
              type: 'page',
              title: 'OpenPlayers',
              url: 'https://openplayers.live/',
              webSocketDebuggerUrl: 'ws://localhost/devtools/page/PAGE1',
            },
          ],
        }) as unknown as Response) as typeof fetch,
      webSocketFactory: (url) => {
        calls.push(`ws:${url}`);
        wsInstance = new MockWebSocket((msg, ws) => {
          queueMicrotask(() => {
            if (msg.method === 'Runtime.evaluate' && String(msg.params?.expression ?? '').includes('scrollWidth')) {
              ws.emit('message', {
                data: JSON.stringify({
                  id: msg.id,
                  result: {
                    result: {
                      value: {
                        url: 'https://openplayers.live/#/tournaments',
                        title: 'OpenPlayers',
                        readyState: 'complete',
                        innerWidth: 390,
                        innerHeight: 844,
                        scrollWidth: 390,
                        clientWidth: 390,
                        horizontalOverflow: false,
                        displayModeStandalone: true,
                        bodyTextLength: 420,
                      },
                    },
                  },
                }),
              });
            } else {
              ws.emit('message', { data: JSON.stringify({ id: msg.id, result: {} }) });
            }
          });
        });
        return wsInstance;
      },
    });

    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Runtime.consoleAPICalled',
        params: { type: 'error', args: [{ value: 'Boom error' }] },
      }),
    });
    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Runtime.exceptionThrown',
        params: { exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: bad' } } },
      }),
    });
    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Network.requestWillBeSent',
        params: { requestId: 'r1', request: { url: 'https://openplayers.live/api/tournaments', method: 'GET' } },
      }),
    });
    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Network.responseReceived',
        params: { requestId: 'r1', response: { status: 500, statusText: 'ISE' } },
      }),
    });
    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Network.requestWillBeSent',
        params: { requestId: 'r2', request: { url: 'https://openplayers.live/canceled', method: 'GET' } },
      }),
    });
    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Network.loadingFailed',
        params: { requestId: 'r2', canceled: true, errorText: 'net::ERR_ABORTED' },
      }),
    });
    wsInstance!.emit('message', {
      data: JSON.stringify({
        method: 'Network.webSocketCreated',
        params: { requestId: 'ws1', url: 'wss://openplayers.live/ws' },
      }),
    });

    const dom = await session.domMetrics();
    expect(dom.horizontalOverflow).toBe(false);
    expect(dom.displayModeStandalone).toBe(true);

    const snap = session.snapshotDiagnostics();
    expect(snap.consoleErrors).toHaveLength(1);
    expect(snap.exceptions).toHaveLength(1);
    expect(snap.failedRequests).toHaveLength(1);
    expect(snap.failedRequests[0].status).toBe(500);
    expect(snap.canceledRequests).toHaveLength(1);
    expect(snap.webSockets).toHaveLength(1);

    await session.close();
    await session.close(); // idempotent

    expect(calls).toEqual([
      'forward:R3CX20LQRAX:49200:localabstract:chrome_devtools_remote',
      'ws:ws://127.0.0.1:49200/devtools/page/PAGE1',
      'remove:R3CX20LQRAX:49200',
    ]);
  });

  it('cleans up ADB port forward when target lookup fails', async () => {
    const calls: string[] = [];
    const transport: CdpAdbTransport = {
      async listDevtoolsUnixSockets() {
        return '@chrome_devtools_remote';
      },
      async forward(serial, port, remote) {
        calls.push(`forward:${serial}:${port}:${remote}`);
      },
      async removeForward(serial, port) {
        calls.push(`remove:${serial}:${port}`);
      },
    };

    await expect(
      connectAndroidCdp({
        serial: 'R3CX20LQRAX',
        transport,
        urlFilter: 'never-matches',
        attachRetryMs: 10,
        reservePort: async () => 49201,
        fetchImpl: (async () =>
          ({
            ok: true,
            json: async () => [{ id: 'X', type: 'page', title: 'Other', url: 'https://example.com' }],
          }) as unknown as Response) as typeof fetch,
      }),
    ).rejects.toThrow(/No matching CDP page target found/);

    expect(calls).toEqual([
      'forward:R3CX20LQRAX:49201:localabstract:chrome_devtools_remote',
      'remove:R3CX20LQRAX:49201',
    ]);
  });

  it('lists CDP targets and removes forward immediately', async () => {
    const removed: number[] = [];
    const res = await listAndroidCdpTargets({
      serial: 'DEV1',
      transport: {
        async listDevtoolsUnixSockets() {
          return '@chrome_devtools_remote';
        },
        async forward() {},
        async removeForward(_s, p) {
          removed.push(p);
        },
      },
      reservePort: async () => 49202,
      fetchImpl: (async (url: string) =>
        ({
          ok: true,
          json: async () => (url.endsWith('/json/version') ? { Browser: 'Chrome/132' } : [{ id: '1', type: 'page', title: 'Home', url: 'https://openplayers.live' }]),
        }) as unknown as Response) as typeof fetch,
    });

    expect(res.version).toEqual({ Browser: 'Chrome/132' });
    expect(res.targets).toHaveLength(1);
    expect(removed).toEqual([49202]);
  });
});
