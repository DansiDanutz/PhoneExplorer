// The Vercel service is stateless. Never import the desktop stdio server here.
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const guide = {
  uri: 'phoneexplorer://setup',
  name: 'Connect PhoneExplorer locally',
  mimeType: 'text/plain',
};
const text = 'Start PhoneExplorer on your Mac. Configure your MCP client to run node with the absolute path to mcp/server.mjs as its argument. Only the local companion connects to your phone. See https://github.com/DansiDanutz/PhoneExplorer/blob/main/docs/MCP.md';
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26'];

export default function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.origin && req.headers.origin !== 'https://' + req.headers.host) {
    return res.status(403).end();
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  const { id, method, params, jsonrpc } = req.body ?? {};
  const error = (code, message, status = 200) =>
    res.status(status).json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (jsonrpc !== '2.0' || typeof method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && typeof id !== 'number')) {
    return error(-32600, 'Invalid request', 400);
  }
  if (id === undefined) return res.status(202).end();
  const reply = (result) => res.status(200).json({ jsonrpc, id, result });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: { resources: {} },
        serverInfo: { name: 'phoneexplorer-setup', version: pkg.version },
      });
    case 'ping': return reply({});
    case 'resources/list': return reply({ resources: [guide] });
    case 'resources/templates/list': return reply({ resourceTemplates: [] });
    case 'resources/read':
      if (params?.uri !== guide.uri) return error(-32002, 'Resource not found');
      return reply({ contents: [{ uri: guide.uri, mimeType: guide.mimeType, text }] });
    default: return error(-32601, 'Method not found');
  }
}
