import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ArtemisHelperClient,
  HELPER_DEVICE_PORT,
  HELPER_SERVICE_NAME,
  HELPER_TOKEN_HEADER,
} from '../artemis-helper';

function runResult(stdout = '', stderr = '', code = 0) {
  return { stdout: Buffer.from(stdout, 'utf8'), stderr, code };
}

describe('ArtemisHelperClient', () => {
  const cleanupDirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const dir of cleanupDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function startHelperServer(handler: {
    requireToken?: string;
    onDump?: () => { status: number; body: string };
  }): Promise<{ port: number; requests: string[] }> {
    const requests: string[] = [];
    const server = createServer((req, res) => {
      const url = req.url ?? '/';
      requests.push(url);
      if (url === '/ping') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, version_code: 6, protocol_version: 2, token_set: true }));
        return;
      }
      if (handler.requireToken && req.headers[HELPER_TOKEN_HEADER.toLowerCase()] !== handler.requireToken) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'unauthorized' }));
        return;
      }
      if (url === '/dump_xml') {
        const reply = handler.onDump?.() ?? {
          status: 200,
          body: '<hierarchy rotation="0"><node text="Settings" /></hierarchy>',
        };
        res.writeHead(reply.status, { 'content-type': 'application/xml' });
        res.end(reply.body);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    return { port: addr.port, requests };
  }

  it('reuses an existing adb forward without creating or removing one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-helper-'));
    cleanupDirs.push(dir);
    const tokenPath = join(dir, 'session.token');
    const token = 'a'.repeat(48);
    writeFileSync(tokenPath, token, 'utf8');

    const { port } = await startHelperServer({ requireToken: token });
    const adbCalls: string[][] = [];
    const client = new ArtemisHelperClient(
      {
        run: async (args) => {
          adbCalls.push(args);
          if (args[0] === 'forward' && args[1] === '--list') {
            return runResult(`R3CX20LQRAX tcp:${port} tcp:${HELPER_DEVICE_PORT}\n`);
          }
          return runResult('');
        },
        text: async () => '',
      },
      { tokenPath },
    );

    const xml = await client.dumpXml('R3CX20LQRAX');
    expect(xml).toContain('<hierarchy');
    await client.dispose();
    expect(adbCalls).toEqual([['forward', '--list']]);
  });

  it('allocates tcp:0 forward when missing and removes only owned forwards on dispose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-helper-'));
    cleanupDirs.push(dir);
    const tokenPath = join(dir, 'session.token');
    const { port } = await startHelperServer({});
    const adbCalls: string[][] = [];

    const client = new ArtemisHelperClient(
      {
        run: async (args) => {
          adbCalls.push(args);
          if (args[0] === 'forward' && args[1] === '--list') return runResult('');
          if (args[2] === 'forward' && args[3] === 'tcp:0') return runResult(`${port}\n`);
          return runResult('');
        },
        text: async () => '',
      },
      { tokenPath },
    );

    const xml = await client.dumpXml('R3CX20LQRAX');
    expect(xml).toContain('<hierarchy');
    const createdToken = readFileSync(tokenPath, 'utf8').trim();
    expect(createdToken).toMatch(/^[0-9a-f]{48}$/);

    await client.dispose();
    expect(adbCalls).toContainEqual(['-s', 'R3CX20LQRAX', 'forward', 'tcp:0', `tcp:${HELPER_DEVICE_PORT}`]);
    expect(adbCalls).toContainEqual(['-s', 'R3CX20LQRAX', 'forward', '--remove', `tcp:${port}`]);
  });

  it('pushes token via SET_TOKEN broadcast on 401 and retries once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-helper-'));
    cleanupDirs.push(dir);
    const tokenPath = join(dir, 'session.token');
    const token = 'b'.repeat(48);
    writeFileSync(tokenPath, token, 'utf8');

    let serverToken = 'stale-token';
    const broadcasts: string[][] = [];
    const server = createServer((req, res) => {
      if (req.headers[HELPER_TOKEN_HEADER.toLowerCase()] !== serverToken) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end('<hierarchy rotation="0"><node text="Battery" /></hierarchy>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const addr = server.address() as { port: number };

    const client = new ArtemisHelperClient(
      {
        run: async (args) => {
          if (args[0] === 'forward' && args[1] === '--list') {
            return runResult(`R3CX20LQRAX tcp:${addr.port} tcp:${HELPER_DEVICE_PORT}\n`);
          }
          return runResult('');
        },
        text: async (_serial, args) => {
          broadcasts.push(args);
          serverToken = token;
          return 'Broadcast completed: result=0';
        },
      },
      { tokenPath },
    );

    const xml = await client.dumpXml('R3CX20LQRAX');
    expect(xml).toContain('Battery');
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toContain('com.artemis.helper.SET_TOKEN');
  });

  it('reports status and returns null gracefully when helper is unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-helper-'));
    cleanupDirs.push(dir);
    const client = new ArtemisHelperClient(
      {
        run: async () => {
          throw new Error('adb offline');
        },
        text: async (_serial, args) => {
          if (args.includes('dumpsys')) return 'versionCode=6 minSdk=24';
          if (args.includes('enabled_accessibility_services')) {
            return `com.grammarly/.Service:${HELPER_SERVICE_NAME}`;
          }
          return '';
        },
      },
      { tokenPath: join(dir, 'session.token') },
    );

    const st = await client.status('R3CX20LQRAX');
    expect(st).toEqual({
      installed: true,
      enabled: true,
      reachable: false,
      versionCode: 6,
      protocolVersion: null,
      localPort: null,
    });
    expect(await client.dumpXml('R3CX20LQRAX')).toBeNull();
  });
});
