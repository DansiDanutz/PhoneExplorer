import { describe, expect, test } from 'vitest';
import { RemoteBridgeService } from '../remote-bridge';

describe('RemoteBridgeService', () => {
  test('reports tailscale status and manages serve enable, token verification, rotation, and disable', async () => {
    const calls: string[][] = [];
    let currentTime = 1_700_000_000_000;
    const service = new RemoteBridgeService({
      tailscaleBin: '/opt/homebrew/bin/tailscale',
      now: () => currentTime,
      exec: async (_bin, args) => {
        calls.push(args);
        if (args[0] === 'status') {
          return {
            stdout: JSON.stringify({
              BackendState: 'Running',
              Self: { DNSName: 'mac-studio.tail1234.ts.net.', Online: true },
            }),
            stderr: '',
          };
        }
        return { stdout: '', stderr: '' };
      },
    });

    service.setBridgePort(49152);
    const initial = await service.status();
    expect(initial.tailscaleInstalled).toBe(true);
    expect(initial.tailscaleConnected).toBe(true);
    expect(initial.dnsName).toBe('mac-studio.tail1234.ts.net');
    expect(initial.enabled).toBe(false);

    const enabled = await service.enable({ httpsPort: 8443, ttlHours: 2 });
    expect(enabled.enabled).toBe(true);
    expect(enabled.url).toBe('https://mac-studio.tail1234.ts.net:8443');
    expect(enabled.mcpUrl).toBe('https://mac-studio.tail1234.ts.net:8443/mcp');
    expect(enabled.token).toMatch(/^[a-f0-9]{64}$/);
    expect(calls.some((c) => c[0] === 'serve' && c[1] === '--bg' && c[2] === '--https=8443' && c[3] === 'http://127.0.0.1:49152')).toBe(true);

    const firstToken = enabled.token!;
    expect(service.verifyToken(firstToken)).toBe(true);
    expect(service.verifyToken('wrong-token')).toBe(false);

    const rotated = await service.rotateToken(4);
    expect(rotated.token).toBeTruthy();
    expect(rotated.token).not.toBe(firstToken);
    expect(service.verifyToken(firstToken)).toBe(false);
    expect(service.verifyToken(rotated.token!)).toBe(true);

    // Advance clock past 4h TTL -> token expires.
    currentTime += 5 * 3_600_000;
    expect(service.verifyToken(rotated.token!)).toBe(false);

    const disabled = await service.disable();
    expect(disabled.enabled).toBe(false);
    expect(disabled.token).toBeNull();
    expect(calls.some((c) => c[0] === 'serve' && c[1] === '--https=8443' && c[2] === 'off')).toBe(true);
  });

  test('fails clearly when tailscale CLI is unavailable or disconnected', async () => {
    const disconnected = new RemoteBridgeService({
      tailscaleBin: '/opt/homebrew/bin/tailscale',
      exec: async () => ({
        stdout: JSON.stringify({ BackendState: 'Stopped', Self: {} }),
        stderr: '',
      }),
    });
    disconnected.setBridgePort(49152);
    await expect(disconnected.enable()).rejects.toThrow(/not connected|Stopped/i);

    const missing = new RemoteBridgeService({
      tailscaleBin: '/nonexistent/tailscale',
      exec: async () => {
        throw new Error('ENOENT tailscale');
      },
    });
    missing.setBridgePort(49152);
    const st = await missing.status();
    expect(st.tailscaleInstalled).toBe(false);
    await expect(missing.enable()).rejects.toThrow(/ENOENT|not installed/i);
  });

  test('revokes the token even if Serve shutdown fails', async () => {
    const service = new RemoteBridgeService({ tailscaleBin: '/bin/tailscale', exec: async (_, args) => {
      if (args.includes('off')) throw new Error('shutdown failed');
      return { stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'mac.test.', Online: true } }), stderr: '' };
    } });
    service.setBridgePort(49152);
    const { token } = await service.enable();
    await expect(service.disable()).rejects.toThrow(/shutdown failed/);
    expect(service.verifyToken(token!)).toBe(false);
  });
});
