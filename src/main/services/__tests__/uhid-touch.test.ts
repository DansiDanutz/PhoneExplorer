import { describe, expect, it, vi } from 'vitest';
import {
  UHID_KEYS_DESCRIPTOR,
  UHID_KEYS_ID,
  UHID_KEY_BACK,
  UHID_KEY_HOME,
  UHID_MAX_COORD,
  UHID_TOUCH_DESCRIPTOR,
  UHID_TOUCH_ID,
  UhidTouchController,
  buildUhidKeyReport,
  buildUhidTouchReport,
  type UhidWriter,
} from '../uhid-touch';

describe('UHID report builders', () => {
  it('exposes valid HID descriptors for touchscreen and consumer keys', () => {
    expect(UHID_TOUCH_DESCRIPTOR[0]).toBe(0x05);
    expect(UHID_TOUCH_DESCRIPTOR[1]).toBe(0x0d);
    expect(UHID_TOUCH_DESCRIPTOR.at(-1)).toBe(0xc0);
    expect(UHID_KEYS_DESCRIPTOR[0]).toBe(0x05);
    expect(UHID_KEYS_DESCRIPTOR[1]).toBe(0x0c);
    expect(UHID_KEYS_DESCRIPTOR.at(-1)).toBe(0xc0);
  });

  it('clamps normalized coordinates to 0..32767 little-endian', () => {
    const down = buildUhidTouchReport({ down: true, x: 1.4, y: -0.2, pressure: 0.5, size: 32 });
    expect(down.length).toBe(11);
    expect(down[0]).toBe(UHID_TOUCH_ID);
    expect(down[1]).toBe(0x03);
    const view = new DataView(down.buffer);
    expect(view.getUint16(3, true)).toBe(UHID_MAX_COORD);
    expect(view.getUint16(5, true)).toBe(0);
    expect(down[7]).toBe(Math.round(0.5 * 255));
    expect(down[8]).toBe(32);
    expect(down[9]).toBe(32);
    expect(down[10]).toBe(1);

    const up = buildUhidTouchReport({ down: false, x: 0.5, y: 0.5 });
    expect(up[1]).toBe(0x00);
    expect(up[7]).toBe(0);
    expect(up[8]).toBe(0);
  });

  it('encodes consumer Home and Back key masks cleanly', () => {
    expect(Array.from(buildUhidKeyReport(UHID_KEY_HOME))).toEqual([UHID_KEYS_ID, 1]);
    expect(Array.from(buildUhidKeyReport(UHID_KEY_BACK))).toEqual([UHID_KEYS_ID, 2]);
    expect(Array.from(buildUhidKeyReport(0))).toEqual([UHID_KEYS_ID, 0]);
  });
});

describe('UhidTouchController', () => {
  function makeWriter(failCreate = false): UhidWriter & {
    created: unknown[];
    inputs: Array<{ id: number; data: Uint8Array }>;
    destroyed: number[];
  } {
    const created: unknown[] = [];
    const inputs: Array<{ id: number; data: Uint8Array }> = [];
    const destroyed: number[] = [];
    return {
      created,
      inputs,
      destroyed,
      uHidCreate: vi.fn(async (msg) => {
        if (failCreate) throw new Error('UHID unsupported on this kernel');
        created.push(msg);
      }),
      uHidInput: vi.fn(async (msg) => {
        inputs.push({ id: msg.id, data: msg.data });
      }),
      uHidDestroy: vi.fn(async (id) => {
        destroyed.push(id);
      }),
    };
  }

  it('does not advertise UHID after an unacknowledged control write', async () => {
    const controller = new UhidTouchController();
    expect(await controller.init(makeWriter(), async () => false)).toBe(false);
    expect(controller.ready).toBe(false);
  });

  it('creates touch and key UHID devices and falls back cleanly on creation error', async () => {
    const failing = makeWriter(true);
    const controller = new UhidTouchController();
    expect(await controller.init(failing, async () => true)).toBe(false);
    expect(controller.ready).toBe(false);

    const writer = makeWriter(false);
    expect(await controller.init(writer, async () => true)).toBe(true);
    expect(controller.ready).toBe(true);
    expect(writer.created).toHaveLength(2);
  });

  it('emits down/move/up transitions and drops stray move before down', async () => {
    const writer = makeWriter();
    const controller = new UhidTouchController();
    await controller.init(writer, async () => true);

    await controller.sendPointer('move', 0.2, 0.2);
    expect(writer.inputs).toHaveLength(0);

    await controller.sendPointer('down', 0.25, 0.5);
    await controller.sendPointer('move', 0.5, 0.5);
    await controller.sendPointer('up', 0.5, 0.5);

    expect(writer.inputs).toHaveLength(3);
    expect(writer.inputs[0].data[1]).toBe(0x03);
    expect(writer.inputs[1].data[1]).toBe(0x03);
    expect(writer.inputs[2].data[1]).toBe(0x00);
  });

  it('performs smooth swipes, taps, nav presses, and destroys devices on teardown', async () => {
    const writer = makeWriter();
    const controller = new UhidTouchController();
    await controller.init(writer, async () => true);

    await controller.tap(0.5, 0.5, 12);
    expect(writer.inputs[0].data[1]).toBe(0x03);
    expect(writer.inputs[1].data[1]).toBe(0x00);

    writer.inputs.length = 0;
    await controller.swipe(0.2, 0.8, 0.2, 0.2, 40, 4);
    expect(writer.inputs).toHaveLength(6); // down + 4 moves + up
    expect(writer.inputs.at(-1)?.data[1]).toBe(0x00);

    writer.inputs.length = 0;
    await controller.pressNav('home');
    await controller.pressNav('back');
    expect(writer.inputs.map((entry) => Array.from(entry.data))).toEqual([
      [UHID_KEYS_ID, UHID_KEY_HOME],
      [UHID_KEYS_ID, 0],
      [UHID_KEYS_ID, UHID_KEY_BACK],
      [UHID_KEYS_ID, 0],
    ]);

    await controller.destroy();
    expect(controller.ready).toBe(false);
    expect(writer.destroyed).toEqual([UHID_TOUCH_ID, UHID_KEYS_ID]);
  });
});
