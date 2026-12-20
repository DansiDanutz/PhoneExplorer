import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ANDROID_KEY,
} from '../../../shared/mirror-keys';
import {
  MacosBleHidService,
  androidKeyToHidUsage,
  asciiToHidUsage,
  buildConsumerHomeReport,
  buildKeyboardHidReport,
  buildMouseHidReport,
} from '../macos-ble-hid';

describe('macOS BLE HID report encoders', () => {
  it('encodes mouse, keyboard, and consumer home HID reports accurately', () => {
    const mouse = buildMouseHidReport(1, -200, 45, 2);
    expect(Array.from(mouse)).toEqual([1, 256 - 127, 45, 2]);

    const key = buildKeyboardHidReport(0x02, 0x04); // Shift + A
    expect(Array.from(key)).toEqual([0x02, 0, 0x04, 0, 0, 0, 0, 0]);

    expect(Array.from(buildConsumerHomeReport(true))).toEqual([0x01]);
    expect(Array.from(buildConsumerHomeReport(false))).toEqual([0x00]);
  });

  it('maps printable ASCII letters, digits, shifted symbols, and whitespace to HID usages', () => {
    expect(asciiToHidUsage('a')).toEqual({ usage: 0x04, shift: false });
    expect(asciiToHidUsage('Z')).toEqual({ usage: 0x1d, shift: true });
    expect(asciiToHidUsage('0')).toEqual({ usage: 0x27, shift: false });
    expect(asciiToHidUsage('!')).toEqual({ usage: 0x1e, shift: true });
    expect(asciiToHidUsage('\n')).toEqual({ usage: 0x28, shift: false });
  });

  it('maps Android named keys (Backspace, Enter, Tab, Arrows, Cmd+C) to USB HID keyboard reports', () => {
    expect(androidKeyToHidUsage(ANDROID_KEY.DEL, 0)).toEqual({ usage: 0x2a, modifiers: 0 });
    expect(androidKeyToHidUsage(ANDROID_KEY.ENTER, 0)).toEqual({ usage: 0x28, modifiers: 0 });
    expect(androidKeyToHidUsage(ANDROID_KEY.TAB, 0)).toEqual({ usage: 0x2b, modifiers: 0 });
    expect(androidKeyToHidUsage(ANDROID_KEY.DPAD_LEFT, 0)).toEqual({ usage: 0x50, modifiers: 0 });
    expect(androidKeyToHidUsage(31, 0x1000)).toEqual({ usage: 0x06, modifiers: 0x08 }); // Cmd+C -> GUI+C
  });
});

describe('MacosBleHidService stdio lifecycle', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)),
    );
  });

  it('drives a mock stdio helper through init, accept, hid acks, home, typing, and stop', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'pe-ble-mock-'));
    tempDirs.push(dir);
    const logPath = join(dir, 'ops.jsonl');
    const mockScript = join(dir, 'mock-helper.mjs');

    await fs.writeFile(
      mockScript,
      `
import readline from 'node:readline';
import { appendFileSync } from 'node:fs';
let rejected = false;
let homeReleases = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  appendFileSync(${JSON.stringify(logPath)}, line + '\\n');
  const msg = JSON.parse(line);
  if (msg.op === 'init') {
    console.log(JSON.stringify({ event: 'radio', state: 'poweredOn' }));
  } else if (msg.op === 'accept') {
    console.log(JSON.stringify({ event: 'advertising', active: Boolean(msg.on) }));
    console.log(JSON.stringify({ event: 'ready', subscribers: 1, central: 'A', sessions: { A: 'first' }, epoch: 'one' }));
  } else if (msg.op === 'hid') {
    const data = Buffer.from(msg.data, 'base64');
    const reject = msg.report === 1 && (data[3] !== 0 || (!rejected && data[0] && data[1]));
    if (reject) rejected = true;
    const failedHomeRelease = msg.report === 3 && data[0] === 0 && ++homeReleases !== 2;
    console.log(JSON.stringify({ event: 'ack', ticket: msg.ticket, ok: !reject && !failedHomeRelease }));
  } else if (msg.op === 'stop') {
    console.log(JSON.stringify({ event: 'stopped' }));
    process.exit(0);
  }
});
`,
      'utf8',
    );

    const svc = new MacosBleHidService({
      helperPath: process.execPath,
      helperArgs: [mockScript],
    });

    const st = await svc.start('PhoneExplorer Test');
    expect(st.running).toBe(true);
    expect(st.radioState).toBe('poweredOn');
    expect(st.advertising).toBe(true);
    expect(st.subscribers).toBe(1);

    expect(svc.centralId).toBe('A');
    // The first Home release succeeds on retry. Both attempts fail on the next press.
    await Promise.all([svc.press('home'), svc.typeText('Hi!')]);
    await expect(svc.press('home')).rejects.toThrow(/rejected/);
    await expect(svc.swipe(0, 0, 0.5, 0.5, 120)).rejects.toThrow(/rejected/);
    const last = JSON.parse((await fs.readFile(logPath, 'utf8')).trim().split('\n').at(-1)!);
    expect([...Buffer.from(last.data, 'base64')]).toEqual([0, 0, 0, 0]);
    await expect(svc.scroll(1)).rejects.toThrow(/rejected/);
    await svc.stop();

    const ops = (await fs.readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { op: string; report?: number });
    expect(ops.some((entry) => entry.op === 'init')).toBe(true);
    expect(ops.some((entry) => entry.op === 'hid' && entry.report === 3)).toBe(true);
    expect(ops.some((entry) => entry.op === 'hid' && entry.report === 2)).toBe(true);
    expect(ops.filter(op => op.op === 'hid').slice(0, 4).map(op => op.report)).toEqual([3, 3, 3, 2]);
    expect(ops.at(-1)?.op).toBe('stop');
  });

  it('drops queued input when the same central reconnects before acknowledgement', async () => {
    const script = `
      let generation = 0;
      const ready = subscribers => console.log(JSON.stringify({ event: 'ready', central: 'A', subscribers,
        epoch: String(++generation), sessions: subscribers ? { A: String(generation) } : {} }));
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const msg = JSON.parse(line);
        if (msg.op === 'accept') ready(1);
        if (msg.op === 'hid') {
          if (msg.ticket === 1) { ready(0); ready(1); }
          console.log(JSON.stringify({ event: 'ack', ticket: msg.ticket, ok: true }));
        }
        if (msg.op === 'stop') process.exit(0);
      });
    `;
    const svc = new MacosBleHidService({ helperPath: process.execPath, helperArgs: ['-e', script] });
    try {
      await svc.start();
      const [, queued] = await Promise.allSettled([svc.scroll(1), svc.scroll(2)]);
      expect(queued).toMatchObject({ status: 'rejected', reason: expect.any(Error) });
      expect(svc.centralId).toBe('A');
      await expect(svc.scroll(3)).resolves.toBeUndefined();
    } finally {
      await svc.stop();
    }
  });

  it.each([false, true])('sends cleanup only to the same connection (replaced=%s)', async (replaced) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'pe-ble-sessions-'));
    tempDirs.push(dir);
    const log = join(dir, 'reports');
    const script = `
      const ready = (sessions, epoch) => console.log(JSON.stringify({
        event: 'ready', central: 'A', subscribers: Object.keys(sessions).length, sessions, epoch,
      }));
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const msg = JSON.parse(line);
        if (msg.op === 'accept') ready({ A: 'first' }, 'one');
        if (msg.op === 'hid') {
          require('node:fs').appendFileSync(${JSON.stringify(log)}, line + '\\n');
          if (msg.ticket === 1) {
            ready({ A: 'first', B: 'other' }, 'two');
            ready({ A: ${replaced ? "'replacement'" : "'first'"} }, 'three');
          }
          console.log(JSON.stringify({ event: 'ack', ticket: msg.ticket, ok: true }));
        }
        if (msg.op === 'stop') process.exit(0);
      });
    `;
    const svc = new MacosBleHidService({ helperPath: process.execPath, helperArgs: ['-e', script] });
    try {
      await svc.start();
      const hold = svc.press('home');
      if (replaced) await expect(hold).rejects.toThrow(/changed/);
      else await hold;
      const reports = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(reports).toHaveLength(replaced ? 1 : 2);
      expect(reports[0]).toMatchObject({ central: 'A', session: 'first', epoch: 'one', cleanup: false });
      if (!replaced) expect(reports[1]).toMatchObject({ session: 'first', cleanup: true, data: 'AA==' });
    } finally { await svc.stop(); }
  });

  it('rejects startup of an unexecutable helper', async () => {
    const svc = new MacosBleHidService({ helperPath: tmpdir() });
    await expect(svc.start('test')).rejects.toThrow();
    expect(svc.status().running).toBe(false);
  });
});
