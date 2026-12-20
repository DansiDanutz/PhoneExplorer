import { expect, it } from 'vitest';
import handle from '../mcp/api/mcp.mjs';

function request(method, params, id = 1, headers = {}) {
  const response = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(data) { return { code: this.code, ...data }; },
    end() { return this.code; },
  };
  return handle({ method: 'POST', headers, body: { jsonrpc: '2.0', id, method, params } }, response);
}

it('exposes setup guidance without granting phone access', () => {
  const init = request('initialize', { protocolVersion: '2025-11-25' });
  expect(init.result.capabilities).toEqual({ resources: {} });
  const [resource] = request('resources/list').result.resources;
  expect(request('resources/read', { uri: resource.uri }).result.contents[0].text).toContain('server.mjs');
  expect(request('resources/read', { uri: 'file:///private' }).error.code).toBe(-32002);
  expect(request('tools/call', { name: 'phone_tap' }).error.code).toBe(-32601);
  expect(request('ping', {}, 1, { origin: 'https://other.invalid' })).toBe(403);
});
