import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';
import { app } from 'electron';
import { ANDROID_KEY } from '../../shared/mirror-keys';
import type { BleHidStatus, KeyAction } from '../../shared/types';

const MOD_LEFT_SHIFT = 0x02;
const MOD_LEFT_ALT = 0x04;
const MOD_LEFT_GUI = 0x08;

const ANDROID_TO_HID: Record<number, number> = {
  [ANDROID_KEY.ENTER]: 0x28,
  [ANDROID_KEY.ESCAPE]: 0x29,
  [ANDROID_KEY.DEL]: 0x2a,
  [ANDROID_KEY.TAB]: 0x2b,
  [ANDROID_KEY.SPACE]: 0x2c,
  [ANDROID_KEY.MOVE_HOME]: 0x4a,
  [ANDROID_KEY.PAGE_UP]: 0x4b,
  [ANDROID_KEY.FORWARD_DEL]: 0x4c,
  [ANDROID_KEY.MOVE_END]: 0x4d,
  [ANDROID_KEY.PAGE_DOWN]: 0x4e,
  [ANDROID_KEY.DPAD_RIGHT]: 0x4f,
  [ANDROID_KEY.DPAD_LEFT]: 0x50,
  [ANDROID_KEY.DPAD_DOWN]: 0x51,
  [ANDROID_KEY.DPAD_UP]: 0x52,
};

const LOWER_DIGITS = '1234567890';
const SHIFTED_DIGITS = '!@#$%^&*()';

const SYMBOL_MAP: Record<string, { usage: number; shift: boolean }> = {
  ' ': { usage: 0x2c, shift: false },
  '\n': { usage: 0x28, shift: false },
  '\r': { usage: 0x28, shift: false },
  '\t': { usage: 0x2b, shift: false },
  '-': { usage: 0x2d, shift: false },
  '_': { usage: 0x2d, shift: true },
  '=': { usage: 0x2e, shift: false },
  '+': { usage: 0x2e, shift: true },
  '[': { usage: 0x2f, shift: false },
  '{': { usage: 0x2f, shift: true },
  ']': { usage: 0x30, shift: false },
  '}': { usage: 0x30, shift: true },
  '\\': { usage: 0x31, shift: false },
  '|': { usage: 0x31, shift: true },
  ';': { usage: 0x33, shift: false },
  ':': { usage: 0x33, shift: true },
  "'": { usage: 0x34, shift: false },
  '"': { usage: 0x34, shift: true },
  '`': { usage: 0x35, shift: false },
  '~': { usage: 0x35, shift: true },
  ',': { usage: 0x36, shift: false },
  '<': { usage: 0x36, shift: true },
  '.': { usage: 0x37, shift: false },
  '>': { usage: 0x37, shift: true },
  '/': { usage: 0x38, shift: false },
  '?': { usage: 0x38, shift: true },
};

function clampInt8(value: number): number {
  return Math.max(-127, Math.min(127, Math.round(value)));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 4-byte relative mouse report (Report ID 1 body): buttons, dx, dy, wheel. */
export function buildMouseHidReport(buttons: number, dx: number, dy: number, wheel = 0): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt8(buttons & 0x07, 0);
  buf.writeInt8(clampInt8(dx), 1);
  buf.writeInt8(clampInt8(dy), 2);
  buf.writeInt8(clampInt8(wheel), 3);
  return buf;
}

/** 8-byte boot keyboard report (Report ID 2 body): modifiers, reserved, 6 keycodes. */
export function buildKeyboardHidReport(modifiers: number, keycode: number): Buffer {
  const buf = Buffer.alloc(8);
  buf[0] = modifiers & 0xff;
  buf[2] = keycode & 0xff;
  return buf;
}

/** 1-byte Consumer Control report (Report ID 3 body): bit 0 = AC Home (0x0223). */
export function buildConsumerHomeReport(pressed: boolean): Buffer {
  return Buffer.from([pressed ? 0x01 : 0x00]);
}

/** Map a single printable ASCII / newline / tab character to USB HID Usage ID + Shift flag. */
export function asciiToHidUsage(ch: string): { usage: number; shift: boolean } | null {
  if (!ch || ch.length === 0) return null;
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) {
    return { usage: 0x04 + (code - 97), shift: false };
  }
  if (code >= 65 && code <= 90) {
    return { usage: 0x04 + (code - 65), shift: true };
  }
  const digitIdx = LOWER_DIGITS.indexOf(ch);
  if (digitIdx >= 0) {
    return { usage: 0x1e + digitIdx, shift: false };
  }
  const shiftDigitIdx = SHIFTED_DIGITS.indexOf(ch);
  if (shiftDigitIdx >= 0) {
    return { usage: 0x1e + shiftDigitIdx, shift: true };
  }
  return SYMBOL_MAP[ch] ?? null;
}

/** Map an Android keycode + metaState from MirrorInput into USB HID Usage ID + HID modifiers (Cmd -> Left GUI for iOS). */
export function androidKeyToHidUsage(
  keyCode: number,
  metaState = 0,
): { usage: number; modifiers: number } | null {
  let usage: number | undefined = ANDROID_TO_HID[keyCode];
  if (usage === undefined) {
    if (keyCode >= 29 && keyCode <= 54) usage = 0x04 + (keyCode - 29);
    else if (keyCode === 7) usage = 0x27;
    else if (keyCode >= 8 && keyCode <= 16) usage = 0x1e + (keyCode - 8);
  }
  if (usage === undefined) return null;
  const modifiers =
    (metaState & 0x1 ? MOD_LEFT_SHIFT : 0) |
    (metaState & 0x2 ? MOD_LEFT_ALT : 0) |
    (metaState & 0x1000 ? MOD_LEFT_GUI : 0);
  return { usage, modifiers };
}

export interface MacosBleHidOptions {
  helperPath?: string;
  helperArgs?: string[];
  onLog?: (line: string) => void;
  onSubscriberChange?: (id: string | null) => void;
}

export class MacosBleHidService {
  private child: ChildProcessWithoutNullStreams | null = null;
  private radioState = 'stopped';
  private advertising = false;
  private subscribers = 0;
  private central: string | null = null;
  private sessionGeneration = 0;
  private connections = new Map<string, string>();
  private epoch = '';
  private operationTarget: { central: string; generation: number; session: string; epoch: string } | null = null;
  private operationQueue: Promise<void> = Promise.resolve();
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const central = this.centralId;
    const helper = this.child;
    const generation = this.sessionGeneration;
    const session = central && this.connections.get(central);
    const epoch = this.epoch;
    const run = this.operationQueue.then(async () => {
      if (!central || !session || !epoch || central !== this.centralId || helper !== this.child || generation !== this.sessionGeneration) {
        throw new Error('BLE input target disconnected or changed.');
      }
      this.operationTarget = { central, generation, session, epoch };
      try { return await operation(); } finally { this.operationTarget = null; }
    });
    this.operationQueue = run.then(() => undefined, () => undefined);
    return run;
  }
  private ticketSeq = 0;
  private lastError: string | undefined;
  private readyWaiter: { resolve: () => void; timer: NodeJS.Timeout } | null = null;
  private readonly pendingAcks = new Map<
    number,
    { resolve: (ok: boolean) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();

  constructor(private readonly options: MacosBleHidOptions = {}) {}

  resolveHelperPath(): string | null {
    if (this.options.helperPath) {
      return existsSync(this.options.helperPath) ? this.options.helperPath : null;
    }
    const envBin = process.env.PHONEEXPLORER_BLE_HID_BIN?.trim();
    if (envBin && existsSync(envBin)) return envBin;
    try {
      const candidate = app.isPackaged
        ? join(process.resourcesPath, 'phoneexplorer-ble-hid')
        : join(app.getAppPath(), '.build', 'native', 'phoneexplorer-ble-hid');
      if (existsSync(candidate)) return candidate;
    } catch {
      // Fallback for test environments outside Electron app lifecycle.
      const devCandidate = join(process.cwd(), '.build', 'native', 'phoneexplorer-ble-hid');
      if (existsSync(devCandidate)) return devCandidate;
    }
    return null;
  }

  get available(): boolean {
    return process.platform === 'darwin' && Boolean(this.resolveHelperPath());
  }

  get ready(): boolean {
    return this.child !== null && this.subscribers > 0;
  }
  get centralId(): string | null { return this.subscribers === 1 ? this.central : null; }

  status(): BleHidStatus {
    const bin = this.resolveHelperPath();
    return {
      supported: process.platform === 'darwin' || Boolean(this.options.helperPath),
      helperFound: Boolean(bin),
      helperPath: bin,
      running: this.child !== null,
      advertising: this.advertising,
      radioState: this.radioState,
      subscribers: this.subscribers,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async start(deviceName = 'PhoneExplorer'): Promise<BleHidStatus> {
    if (this.child) return this.status();
    const bin = this.resolveHelperPath();
    if (!bin) {
      throw new Error(
        'macOS BLE HID helper is not built yet. Run: npm run build:macos-helper',
      );
    }
    this.lastError = undefined;
    const child = spawn(bin, this.options.helperArgs ?? [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.radioState = 'starting';
    this.advertising = false;
    this.subscribers = 0;

    const failed = (error: Error) => {
      if (this.child === child) this.handleProcessFailure(error);
    };
    child.on('error', failed);
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => { child.off('error', reject); resolve(); });
    });
    if (this.child !== child) throw new Error('BLE helper startup cancelled.');
    child.stdin.on('error', failed);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => { if (this.child === child) this.handleLine(line); });
    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) this.options.onLog?.(`[ble-hid] ${text}`);
    });
    child.once('exit', (code) => {
      rl.close();
      if (this.child === child) {
        this.child = null;
        this.advertising = false;
        this.subscribers = 0;
        this.sessionGeneration++;
        this.connections.clear();
        this.epoch = '';
        this.central = null;
        this.options.onSubscriberChange?.(null);
        this.radioState = code && code !== 0 ? `exited:${code}` : 'stopped';
        this.resolveReadyWaiter();
        this.rejectPending(new Error('BLE HID helper exited.'));
      }
    });

    const readyPromise = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (this.readyWaiter?.timer === timer) this.resolveReadyWaiter();
      }, 1_000);
      timer.unref?.();
      this.readyWaiter = { resolve, timer };
    });

    this.writeOp({ op: 'init', name: deviceName });
    this.writeOp({ op: 'accept', on: true });
    await readyPromise;
    if (this.child !== child) throw new Error(this.lastError ?? 'BLE helper exited during startup.');
    return this.status();
  }

  async stop(): Promise<void> {
    this.resolveReadyWaiter();
    const child = this.child;
    if (!child) return;
    if (child.stdin?.writable) this.writeOp({ op: 'stop' });
    this.child = null;
    this.advertising = false;
    this.subscribers = 0;
    this.sessionGeneration++;
    this.connections.clear();
    this.epoch = '';
    this.central = null;
    this.options.onSubscriberChange?.(null);
    this.radioState = 'stopped';
    this.rejectPending(new Error('BLE HID stopped.'));
    await sleep(40);
    if (child.pid && !child.killed) child.kill('SIGTERM');
  }

  private resolveReadyWaiter(): void {
    const waiter = this.readyWaiter;
    if (!waiter) return;
    this.readyWaiter = null;
    clearTimeout(waiter.timer);
    waiter.resolve();
  }

  private rejectPending(err: Error): void {
    for (const [ticket, entry] of this.pendingAcks) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pendingAcks.delete(ticket);
    }
  }

  private writeOp(payload: Record<string, unknown>): void {
    try {
      if (!this.child?.stdin?.writable) throw new Error('BLE HID helper is not running.');
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (error) {
      this.handleProcessFailure(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  private handleProcessFailure(error: Error): void {
    this.lastError = error.message;
    const child = this.child;
    this.child = null;
    this.subscribers = 0;
    this.sessionGeneration++;
    this.connections.clear();
    this.epoch = '';
    this.central = null;
    this.advertising = false;
    this.radioState = 'stopped';
    this.options.onSubscriberChange?.(null);
    if (child?.pid && !child.killed) child.kill('SIGTERM');
    this.resolveReadyWaiter();
    this.rejectPending(error);
  }

  private handleLine(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const event = msg.event;
    if (event === 'radio' && typeof msg.state === 'string') {
      this.radioState = msg.state;
      if (msg.state !== 'unknown' && msg.state !== 'poweredOn') {
        this.resolveReadyWaiter();
      }
    } else if (event === 'advertising') {
      this.advertising = Boolean(msg.active);
    } else if (event === 'ready') {
      const previous = this.centralId;
      if (typeof msg.subscribers === 'number') this.subscribers = msg.subscribers;
      this.central = this.subscribers === 1 && typeof msg.central === 'string' && msg.central ? msg.central : null;
      const epoch = typeof msg.epoch === 'string' ? msg.epoch : '';
      this.connections.clear();
      if (msg.sessions && typeof msg.sessions === 'object') {
        for (const [id, session] of Object.entries(msg.sessions)) {
          if (typeof session === 'string' && session) this.connections.set(id, session);
        }
      }
      if (!this.central || !this.connections.has(this.central) || !epoch) this.central = null;
      if (previous !== this.centralId || this.epoch !== epoch) {
        this.epoch = epoch;
        this.sessionGeneration++;
        this.options.onSubscriberChange?.(this.centralId);
      }
      if (typeof msg.radio === 'string') this.radioState = msg.radio;
      if (typeof msg.advertising === 'boolean') this.advertising = msg.advertising;
      this.resolveReadyWaiter();
    } else if (event === 'error' && typeof msg.message === 'string') {
      this.lastError = msg.message;
      this.options.onLog?.(`[ble-hid] ${msg.message}`);
      this.resolveReadyWaiter();
    } else if (event === 'ack' && typeof msg.ticket === 'number') {
      const entry = this.pendingAcks.get(msg.ticket);
      if (entry) {
        this.pendingAcks.delete(msg.ticket);
        clearTimeout(entry.timer);
        if (msg.ok === true) entry.resolve(true);
        else entry.reject(new Error('BLE HID report was rejected by the helper.'));
      }
    }
  }

  private async sendHid(report: 1 | 2 | 3, data: Buffer, cleanup = false): Promise<boolean> {
    if (!this.child) throw new Error('BLE HID helper is not running.');
    const target = this.operationTarget;
    if (!target || this.connections.get(target.central) !== target.session ||
        (cleanup ? !data.every(byte => byte === 0) :
          target.central !== this.centralId || target.generation !== this.sessionGeneration)) {
      throw new Error('BLE input target changed during operation.');
    }
    const ticket = ++this.ticketSeq;
    const ok = await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(ticket);
        reject(new Error(`BLE HID report ${report} timed out.`));
      }, 2_000);
      this.pendingAcks.set(ticket, { resolve, reject, timer });
      try { this.writeOp({
        op: 'hid',
        central: target.central,
        session: target.session,
        epoch: target.epoch,
        cleanup,
        ticket,
        report,
        data: data.toString('base64'),
      }); } catch (error) { clearTimeout(timer); this.pendingAcks.delete(ticket); reject(error); }
    });
    return ok;
  }

  async scroll(dy: number): Promise<void> {
    return this.enqueue(async () => {
      await this.sendHid(1, buildMouseHidReport(0, 0, 0, Math.round(dy) || Math.sign(dy)));
    });
  }

  private async homeCursor(): Promise<void> {
    for (let i = 0; i < 12; i += 1) {
      await this.sendHid(1, buildMouseHidReport(0, -120, -120, 0));
      await sleep(8);
    }
  }

  async moveTo(nx: number, ny: number): Promise<void> { return this.enqueue(() => this.moveToInternal(nx, ny)); }
  private async moveToInternal(nx: number, ny: number): Promise<void> {
    await this.homeCursor();
    const x = clamp01(nx);
    const y = clamp01(ny);
    const targetDx = Math.round(x * 320);
    const targetDy = Math.round(y * 680);
    let remX = targetDx;
    let remY = targetDy;
    while (remX !== 0 || remY !== 0) {
      const stepX = Math.max(-80, Math.min(80, remX));
      const stepY = Math.max(-80, Math.min(80, remY));
      await this.sendHid(1, buildMouseHidReport(0, stepX, stepY, 0));
      remX -= stepX;
      remY -= stepY;
      await sleep(10);
    }
  }

  private async releaseReport(report: 1 | 2 | 3, data: Buffer): Promise<void> {
    try {
      await this.sendHid(report, data, true);
    } catch {
      // CoreBluetooth may temporarily reject updates while its transmit queue is full.
      await sleep(40);
      await this.sendHid(report, data, true);
    }
  }

  private async withHeldReport(
    report: 1 | 2 | 3, down: Buffer, up: Buffer, action: () => Promise<void>,
  ): Promise<void> {
    try {
      await this.sendHid(report, down);
      await action();
    } catch (error) {
      await this.releaseReport(report, up).catch(() => undefined);
      throw error;
    }
    await this.releaseReport(report, up);
  }

  async tap(nx: number, ny: number): Promise<void> {
    return this.enqueue(() => this.holdPointer(nx, ny, 30));
  }

  async longPress(nx: number, ny: number, durationMs = 700): Promise<void> {
    return this.enqueue(() => this.holdPointer(nx, ny, Math.max(300, durationMs)));
  }

  private async holdPointer(nx: number, ny: number, durationMs: number): Promise<void> {
    await this.moveToInternal(nx, ny);
    await this.withHeldReport(1, buildMouseHidReport(1, 0, 0, 0), buildMouseHidReport(0, 0, 0, 0),
      () => sleep(durationMs));
  }

  async swipe(x1: number, y1: number, x2: number, y2: number, durationMs = 320): Promise<void> { return this.enqueue(() => this.swipeInternal(x1, y1, x2, y2, durationMs)); }
  private async swipeInternal(x1: number, y1: number, x2: number, y2: number, durationMs = 320): Promise<void> {
    const sx = clamp01(x1);
    const sy = clamp01(y1);
    const ex = clamp01(x2);
    const ey = clamp01(y2);
    await this.moveToInternal(sx, sy);
    await this.withHeldReport(1, buildMouseHidReport(1, 0, 0, 0), buildMouseHidReport(0, 0, 0, 0), async () => {
      const steps = Math.max(4, Math.min(16, Math.round(durationMs / 24)));
      const delay = Math.max(10, Math.round(durationMs / steps));
      const totalDx = (ex - sx) * 320;
      const totalDy = (ey - sy) * 680;
      for (let i = 1; i <= steps; i += 1) {
        await sleep(delay);
        await this.sendHid(
          1,
          buildMouseHidReport(1, Math.round(totalDx / steps), Math.round(totalDy / steps), 0),
        );
      }
    });
  }

  async press(key: KeyAction): Promise<void> { return this.enqueue(() => this.pressInternal(key)); }
  private async pressInternal(key: KeyAction): Promise<void> {
    if (key === 'home') {
      await this.withHeldReport(3, buildConsumerHomeReport(true), buildConsumerHomeReport(false), () => sleep(24));
      return;
    }
    if (key === 'back') {
      await this.swipeInternal(0.015, 0.5, 0.42, 0.5, 220);
      return;
    }
    if (key === 'recents') {
      await this.swipeInternal(0.5, 0.98, 0.5, 0.65, 380);
      return;
    }
    throw new Error(`BLE HID does not support hardware key "${key}".`);
  }

  async typeText(text: string): Promise<void> { return this.enqueue(() => this.typeTextInternal(text)); }
  private async typeTextInternal(text: string): Promise<void> {
    for (const ch of text) {
      const mapped = asciiToHidUsage(ch);
      if (!mapped) continue;
      const mod = mapped.shift ? MOD_LEFT_SHIFT : 0;
      await this.withHeldReport(2, buildKeyboardHidReport(mod, mapped.usage), buildKeyboardHidReport(0, 0),
        () => sleep(16));
      await sleep(16);
    }
  }

  async sendAndroidKey(keyCode: number, metaState: number, action: 'down' | 'up'): Promise<boolean> {
    const mapped = androidKeyToHidUsage(keyCode, metaState);
    if (!mapped) return false;
    const report =
      action === 'down'
        ? buildKeyboardHidReport(mapped.modifiers, mapped.usage)
        : buildKeyboardHidReport(0, 0);
    return this.enqueue(async () => {
      if (action === 'down') return this.sendHid(2, report);
      await this.releaseReport(2, report);
      return true;
    });
  }
}
