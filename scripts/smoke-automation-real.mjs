// Opt-in smoke test of the agent automation tools on a REAL Android phone.
// It opens Settings, scrolls to "About phone" and returns Home; nothing else.
//   npm run build && node scripts/smoke-automation-real.mjs [serial] ["About phone" in the phone's language]
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const serial = process.argv[2];
const aboutLabel = process.argv[3] || 'About phone';
const dataDir = join(root, '.data', 'automation-smoke');
await rm(dataDir, { recursive: true, force: true });
await mkdir(dataDir, { recursive: true });
await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ autoPreview: false, reduceMotion: true }));

const env = { ...process.env, PHONEEXPLORER_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: ['.', '--no-sandbox'], env, timeout: 60_000 });
let child;
let id = 0;
try {
  await app.firstWindow();
  const bridgeFile = join(dataDir, 'mcp-bridge.json');
  for (let i = 0; i < 60; i += 1) {
    try {
      await readFile(bridgeFile);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  child = spawn(process.execPath, [join(root, 'mcp', 'server.mjs')], {
    env: { ...process.env, PHONEEXPLORER_BRIDGE_FILE: bridgeFile, AGENT_DESKTOP_BIN: '/nonexistent' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const rpc = (method, params) =>
    new Promise((resolve) => {
      id += 1;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const call = async (name, args = {}) => {
    const started = Date.now();
    const { result } = await rpc('tools/call', { name, arguments: args });
    const text = result.content.find((item) => item.type === 'text')?.text ?? '';
    const image = result.content.find((item) => item.type === 'image');
    console.log(`\n== ${name} (${Date.now() - started} ms)${result.isError ? ' ERROR' : ''}`);
    console.log(text.split('\n').slice(0, 25).join('\n'));
    if (image) console.log(`[image ${image.mimeType}, ${Math.round((image.data.length * 3) / 4 / 1024)} KiB]`);
    return result;
  };
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });

  const status = JSON.parse((await call('phone_refresh')).content[0].text);
  const device = status.devices.find((d) => d.platform === 'android' && !d.isDemo && (!serial || d.serial === serial));
  if (!device) throw new Error('No real Android phone is connected.');
  await call('phone_select_device', { id: device.id });

  const failures = [];
  const expectOk = (label, result) => result.isError && failures.push(label);
  expectOk('home', await call('phone_run_flow', { steps: [{ pressKey: 'home' }] }));
  expectOk('snapshot', await call('phone_snapshot'));
  expectOk('view', await call('phone_view', { maxWidth: 360 }));
  expectOk(
    'flow',
    await call('phone_run_flow', {
      steps: [
        { launchApp: 'com.android.settings' },
        { wait: 1500 },
        { scrollUntilVisible: aboutLabel, direction: 'down', maxSwipes: 12 },
        { assertVisible: aboutLabel },
        { assertNotVisible: 'This text should never exist 42' },
        { screenshot: 'Automation smoke · Settings' },
        { pressKey: 'home' },
      ],
    }),
  );
  const missing = await call('phone_tap_on', { selector: 'Definitely-not-on-screen-xyz' });
  if (!missing.isError) failures.push('missing element should fail');
  if (failures.length) throw new Error(`Smoke failures: ${failures.join(', ')}`);
  console.log('\nAUTOMATION_SMOKE_OK');
} finally {
  child?.kill('SIGTERM');
  await app.close();
}
