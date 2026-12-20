import type { ScrcpyControlMessageWriter } from '@yume-chan/scrcpy';

/** Maximum logical coordinate in the UHID absolute touchscreen report. */
export const UHID_MAX_COORD = 32767;
export const UHID_TOUCH_ID = 1;
export const UHID_KEYS_ID = 2;
export const UHID_KEY_HOME = 1;
export const UHID_KEY_BACK = 2;

const GOOGLE_VENDOR_ID = 0x18d1;

/**
 * Standard USB HID Digitizer / Touch Screen report descriptor (Report ID 1).
 * Android's kernel `hid-multitouch` driver binds this as a native touchscreen
 * input device without setting `FLAG_IS_INJECTED` on MotionEvents.
 */
export const UHID_TOUCH_DESCRIPTOR = new Uint8Array([
  0x05, 0x0d, 0x09, 0x04, 0xa1, 0x01, // Usage Page (Digitizers), Usage (Touch Screen), Collection (Application)
  0x85, 0x01, 0x09, 0x22, 0xa1, 0x02, //   Report ID (1), Usage (Finger), Collection (Logical)
  0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02, // Tip Switch (1 bit)
  0x09, 0x32, 0x81, 0x02, // In Range (1 bit)
  0x75, 0x06, 0x81, 0x03, // Padding (6 bits)
  0x75, 0x08, 0x09, 0x51, 0x25, 0x7f, 0x81, 0x02, // Contact Identifier (8 bits)
  0x05, 0x01, 0x26, 0xff, 0x7f, 0x75, 0x10, 0x09, 0x30, 0x81, 0x02, 0x09, 0x31, 0x81, 0x02, // X, Y (0..32767)
  0x05, 0x0d, 0x26, 0xff, 0x00, 0x75, 0x08, 0x09, 0x30, 0x81, 0x02, 0x09, 0x48, 0x81, 0x02, 0x09, 0x49, 0x81, 0x02, // Pressure, Width, Height
  0xc0, // End Logical Collection
  0x09, 0x54, 0x25, 0x0a, 0x75, 0x08, 0x81, 0x02, // Contact Count
  0xc0, // End Application Collection
]);

/**
 * Standard USB HID Consumer Control report descriptor (Report ID 2) for Home and Back.
 */
export const UHID_KEYS_DESCRIPTOR = new Uint8Array([
  0x05, 0x0c, 0x09, 0x01, 0xa1, 0x01, // Usage Page (Consumer), Usage (Consumer Control), Collection (Application)
  0x85, 0x02, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, // Report ID (2), 1-bit flags
  0x0a, 0x23, 0x02, 0x81, 0x02, // AC Home (0x0223)
  0x0a, 0x24, 0x02, 0x81, 0x02, // AC Back (0x0224)
  0x75, 0x06, 0x81, 0x03, // Padding (6 bits)
  0xc0, // End Collection
]);

export type UhidWriter = Pick<
  ScrcpyControlMessageWriter,
  'uHidCreate' | 'uHidInput' | 'uHidDestroy'
>;

export interface UhidTouchReportInput {
  down: boolean;
  /** Normalized horizontal coordinate `0..1`. */
  x: number;
  /** Normalized vertical coordinate `0..1`. */
  y: number;
  /** Normalized contact pressure `0..1` (defaults to `0.42` when down, `0` when up). */
  pressure?: number;
  /** Logical contact diameter `0..255` (defaults to `28` when down, `0` when up). */
  size?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Build an 11-byte HID touchscreen report for normalized `0..1` coordinates. */
export function buildUhidTouchReport(input: UhidTouchReportInput): Uint8Array {
  const report = new Uint8Array(11);
  const view = new DataView(report.buffer);
  const nx = clamp01(input.x);
  const ny = clamp01(input.y);
  const pressure = input.down ? clamp01(input.pressure ?? 0.42) : 0;
  const size = Math.max(0, Math.min(255, Math.round(input.size ?? (input.down ? 28 : 0))));

  report[0] = UHID_TOUCH_ID;
  report[1] = input.down ? 0x03 : 0x00; // Tip Switch (bit 0) + In Range (bit 1)
  report[2] = 0; // Contact ID 0
  view.setUint16(3, Math.round(nx * UHID_MAX_COORD), true);
  view.setUint16(5, Math.round(ny * UHID_MAX_COORD), true);
  report[7] = input.down ? Math.round(pressure * 255) : 0;
  report[8] = size;
  report[9] = size;
  report[10] = 1; // Contact Count
  return report;
}

/** Build a 2-byte HID Consumer Control report (`UHID_KEY_HOME | UHID_KEY_BACK`, or `0` to release). */
export function buildUhidKeyReport(mask: number): Uint8Array {
  return new Uint8Array([UHID_KEYS_ID, mask & 0x03]);
}

/**
 * Manages kernel-level Android UHID virtual touchscreen + Home/Back input
 * over an active scrcpy control channel, falling back cleanly if unavailable.
 */
export class UhidTouchController {
  private writer: UhidWriter | null = null;
  private isReady = false;
  private isDown = false;
  private lastX = 0.5;
  private lastY = 0.5;

  get ready(): boolean {
    return this.isReady && this.writer !== null;
  }

  async init(writer: UhidWriter, registered: () => Promise<boolean>): Promise<boolean> {
    await this.destroy();
    try {
      await writer.uHidCreate({
        id: UHID_TOUCH_ID,
        vendorId: GOOGLE_VENDOR_ID,
        productId: 0x0001,
        name: 'PhoneExplorer Touch',
        data: UHID_TOUCH_DESCRIPTOR,
      });
      await writer.uHidCreate({
        id: UHID_KEYS_ID,
        vendorId: GOOGLE_VENDOR_ID,
        productId: 0x0002,
        name: 'PhoneExplorer Keys',
        data: UHID_KEYS_DESCRIPTOR,
      });
      // The control channel only acknowledges a write. Wait for Android's input registry.
      if (!(await registered())) throw new Error('Android did not register the UHID devices.');
      this.writer = writer;
      this.isReady = true;
      this.isDown = false;
      return true;
    } catch {
      this.writer = null;
      this.isReady = false;
      this.isDown = false;
      return false;
    }
  }

  private ensure(): UhidWriter {
    if (!this.isReady || !this.writer) {
      throw new Error('UHID touch controller is not ready.');
    }
    return this.writer;
  }

  async sendPointer(action: 'down' | 'move' | 'up', nx: number, ny: number): Promise<void> {
    const writer = this.ensure();
    const x = clamp01(nx);
    const y = clamp01(ny);
    if (action === 'move' && !this.isDown) return;
    this.lastX = x;
    this.lastY = y;
    const down = action !== 'up';
    this.isDown = down;
    await writer.uHidInput({
      id: UHID_TOUCH_ID,
      data: buildUhidTouchReport({
        down,
        x,
        y,
        pressure: down ? 0.45 : 0,
        size: down ? 28 : 0,
      }),
    });
  }

  async tap(nx: number, ny: number, holdMs = 36): Promise<void> {
    const writer = this.ensure();
    const x = clamp01(nx);
    const y = clamp01(ny);
    this.lastX = x;
    this.lastY = y;
    this.isDown = true;
    await writer.uHidInput({
      id: UHID_TOUCH_ID,
      data: buildUhidTouchReport({ down: true, x, y, pressure: 0.48, size: 30 }),
    });
    await sleep(Math.max(12, holdMs));
    this.isDown = false;
    await writer.uHidInput({
      id: UHID_TOUCH_ID,
      data: buildUhidTouchReport({ down: false, x, y, pressure: 0, size: 0 }),
    });
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs = 300,
    steps?: number,
  ): Promise<void> {
    const writer = this.ensure();
    const sx = clamp01(x1);
    const sy = clamp01(y1);
    const ex = clamp01(x2);
    const ey = clamp01(y2);
    const totalSteps = Math.max(4, Math.min(40, steps ?? Math.round(durationMs / 16)));
    const stepDelay = Math.max(8, Math.round(durationMs / totalSteps));

    this.isDown = true;
    await writer.uHidInput({
      id: UHID_TOUCH_ID,
      data: buildUhidTouchReport({ down: true, x: sx, y: sy, pressure: 0.4, size: 28 }),
    });

    for (let i = 1; i <= totalSteps; i += 1) {
      const linear = i / totalSteps;
      // Smooth ease-in-out acceleration curve like a human finger swipe.
      const eased = linear * linear * (3 - 2 * linear);
      const px = sx + (ex - sx) * eased;
      const py = sy + (ey - sy) * eased;
      const pressure = 0.38 + Math.sin(linear * Math.PI) * 0.14;
      this.lastX = px;
      this.lastY = py;
      await sleep(stepDelay);
      await writer.uHidInput({
        id: UHID_TOUCH_ID,
        data: buildUhidTouchReport({ down: true, x: px, y: py, pressure, size: 30 }),
      });
    }

    this.isDown = false;
    this.lastX = ex;
    this.lastY = ey;
    await writer.uHidInput({
      id: UHID_TOUCH_ID,
      data: buildUhidTouchReport({ down: false, x: ex, y: ey, pressure: 0, size: 0 }),
    });
  }

  async pressNav(key: 'home' | 'back'): Promise<void> {
    const writer = this.ensure();
    const mask = key === 'home' ? UHID_KEY_HOME : UHID_KEY_BACK;
    await writer.uHidInput({ id: UHID_KEYS_ID, data: buildUhidKeyReport(mask) });
    await sleep(24);
    await writer.uHidInput({ id: UHID_KEYS_ID, data: buildUhidKeyReport(0) });
  }

  async destroy(): Promise<void> {
    const writer = this.writer;
    const wasReady = this.isReady;
    if (writer && wasReady && this.isDown) {
      await writer
        .uHidInput({
          id: UHID_TOUCH_ID,
          data: buildUhidTouchReport({ down: false, x: this.lastX, y: this.lastY, pressure: 0, size: 0 }),
        })
        .catch(() => undefined);
    }
    this.writer = null;
    this.isReady = false;
    this.isDown = false;
    if (!writer || !wasReady) return;
    await writer.uHidDestroy(UHID_TOUCH_ID).catch(() => undefined);
    await writer.uHidDestroy(UHID_KEYS_ID).catch(() => undefined);
  }
}
