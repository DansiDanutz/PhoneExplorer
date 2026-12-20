import { describe, expect, test } from 'vitest';
import { handleHttpMcpMessage, type HttpMcpDispatch } from '../../mcp-http';

describe('Streamable HTTP MCP handler (/mcp)', () => {
  const dispatch: HttpMcpDispatch = async (method, path, body) => {
    if (method === 'GET' && path === '/v1/status') {
      return { ok: true, activeDevice: { id: 'demo-android', name: 'Pixel 8' }, devices: [] };
    }
    if (method === 'POST' && path === '/v1/tap') {
      return { ok: true, tapped: body };
    }
    if (method === 'GET' && path === '/v1/remote/status') {
      return { ok: true, enabled: false };
    }
    throw new Error(`Unexpected dispatch: ${method} ${path}`);
  };

  test('handles initialize, notifications/initialized (202), tools/list, and tools/call', async () => {
    const init = await handleHttpMcpMessage(dispatch, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    });
    expect(init.status).toBe(200);
    expect((init.body as { result: { serverInfo: { version: string } } }).result.serverInfo.version).toBe('0.4.0');

    const notif = await handleHttpMcpMessage(dispatch, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notif.isNotification).toBe(true);
    expect(notif.status).toBe(202);

    const listed = await handleHttpMcpMessage(dispatch, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = (listed.body as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    expect(tools).toContain('phone_status');
    expect(tools).toContain('phone_audit_parity');
    expect(tools).toContain('phone_remote_enable');

    const callOk = await handleHttpMcpMessage(dispatch, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'phone_tap', arguments: { deviceId: 'demo-android', x: 0.5, y: 0.5 } },
    });
    const content = (callOk.body as { result: { content: Array<{ text: string }> } }).result.content;
    expect(JSON.parse(content[0].text)).toEqual({ tapped: { deviceId: 'demo-android', x: 0.5, y: 0.5 } });

    const callMissing = await handleHttpMcpMessage(dispatch, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'nonexistent_tool', arguments: {} },
    });
    expect((callMissing.body as { result: { isError: boolean } }).result.isError).toBe(true);
  });

  test.each([['phone_assert', { passed: false }], ['phone_run_flow', { report: { passed: false } }]])(
    'marks a failed %s as a tool error', async (name, evidence) => {
      const result = await handleHttpMcpMessage(async () => evidence, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} },
      });
      expect(result.body).toMatchObject({ result: { isError: true } });
    });
});
