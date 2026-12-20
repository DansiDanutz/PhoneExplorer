import { randomUUID } from 'node:crypto';
import { clipboard, ipcMain, type BrowserWindow } from 'electron';
import {
  NAV_KEYCODES,
  type MirrorEvent,
  type MirrorInput,
  type MirrorMode,
  type MirrorNavKey,
  type MirrorVideoPacket,
} from '../shared/mirror-keys';
import type { AirPlayStatus, KeyAction, MirrorCaptureResponse } from '../shared/types';
import { AirPlayReceiver } from './services/airplay-receiver';
import { ESP32_MAX_ABS, Esp32HidClient, Esp32VideoStream, relativePointerDelta } from './services/esp32-ios';
import type { DeviceManager } from './services/manager';
import { parseMirrorInput } from './services/mirror-input';
import { ScrcpyMirror } from './services/scrcpy-mirror';

/**
 * IPC for the live phone mirror across Android (scrcpy) and iPhone
 * (ESP32-S3 AirPlay + HID or external AirPlay receiver + BLE HID / idb).
 */

const MAX_CLIPBOARD = 100_000;
const CAPTURE_TIMEOUT_MS = 1_500;
const ANDROID_KEYCODE_WAKEUP = 224;

export interface MirrorController {
  isActiveFor(deviceId: string): boolean;
  grabFrame(): Promise<{ png: Buffer; width: number; height: number } | null>;
  tap(nx: number, ny: number, width: number, height: number): Promise<void>;
  longPress(nx: number, ny: number, durationMs: number, width: number, height: number): Promise<void>;
  swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs: number,
    width: number,
    height: number,
  ): Promise<void>;
  press(key: KeyAction): Promise<void>;
  typeText(text: string): Promise<void>;
  inputEngine(): 'uhid' | 'scrcpy' | 'esp32' | 'ble-hid' | 'idb';
  airplayStatus(): AirPlayStatus;
  stop(): Promise<void>;
}

interface MirrorIpcOptions {
  manager: DeviceManager;
  getWindow: () => BrowserWindow | null;
}

type ActiveBackend = 'none' | 'scrcpy' | 'esp32' | 'airplay';

export function registerMirrorIpc({ manager, getWindow }: MirrorIpcOptions): MirrorController {
  let lastClipboard = '';
  let activeDeviceId: string | null = null;
  let activeDeviceSerial: string | null = null;
  let activeBackend: ActiveBackend = 'none';
  let activeEsp32Hid: Esp32HidClient | null = null;
  let activeEsp32PointerMode: 'abs' | 'relative' = 'abs';
  let activeEsp32Pointer: { x: number; y: number } | null = null;
  let airplayDownAt: { x: number; y: number; ts: number } | null = null;
  let liveReady = false;

  const pendingCaptures = new Map<
    string,
    {
      resolve: (value: { png: Buffer; width: number; height: number } | null) => void;
      timer: NodeJS.Timeout;
    }
  >();

  const clearPendingCaptures = (): void => {
    for (const [id, entry] of pendingCaptures) {
      clearTimeout(entry.timer);
      entry.resolve(null);
      pendingCaptures.delete(id);
    }
  };

  const emit = (event: MirrorEvent): void => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send('phone:mirror', event);
  };

  const sink = {
    onStatus: (
      status: 'starting' | 'live' | 'stopped' | 'error',
      message?: string,
      codec?: number,
    ) => {
      if (status === 'live') {
        liveReady = true;
      } else if (status === 'stopped' || status === 'error') {
        liveReady = false;
        activeDeviceId = null;
        activeDeviceSerial = null;
        activeBackend = 'none';
        activeEsp32Hid = null;
        clearPendingCaptures();
      }
      emit({
        kind: 'status',
        status,
        mode: scrcpy.mode,
        ...(message ? { message } : {}),
        ...(codec !== undefined ? { codec } : {}),
      });
    },
    onVideo: (packet: MirrorVideoPacket) => emit({ kind: 'video', packet }),
    onClipboard: (text: string) => {
      if (text.length > MAX_CLIPBOARD || text === lastClipboard) return;
      lastClipboard = text;
      clipboard.writeText(text);
    },
    onLog: (line: string) => {
      if (/error|exception|fail|denied|display/i.test(line)) console.error(`[mirror] ${line}`);
    },
  };

  const scrcpy = new ScrcpyMirror({
    onStatus: sink.onStatus,
    onVideo: (packet) => emit({ kind: 'video', packet }),
    onClipboard: sink.onClipboard,
    onLog: sink.onLog,
  });

  const esp32Video = new Esp32VideoStream({
    onStatus: sink.onStatus,
    onVideo: (packet) => emit({ kind: 'video', packet }),
    onLog: sink.onLog,
  });

  const airplay = new AirPlayReceiver(
    {
      onStatus: sink.onStatus,
      onVideo: (packet) => emit({ kind: 'video', packet }),
      onLog: sink.onLog,
    },
    () => manager.getState().settings.airplayReceiverPath,
  );

  let inputGeneration = 0;
  const stopAllBackends = async (): Promise<void> => {
    inputGeneration++;
    activeBackend = 'none';
    await inputQueue;
    if (activeEsp32Hid && activeEsp32Pointer) await activeEsp32Hid.sendCommand('release').catch(() => undefined);
    activeDeviceId = null;
    activeDeviceSerial = null;
    activeEsp32Hid = null;
    activeEsp32Pointer = null;
    airplayDownAt = null;
    liveReady = false;
    clearPendingCaptures();
    await Promise.all([
      scrcpy.stop().catch(() => undefined),
      esp32Video.stop().catch(() => undefined),
      airplay.stop().catch(() => undefined),
    ]);
  };

  const processIosMirrorInput = async (input: MirrorInput, receivedAt: number): Promise<void> => {
    if (activeBackend === 'esp32' && activeEsp32Hid) {
      if (input.type === 'pointer') {
        if (input.action === 'hover') return;
        if (input.action === 'down') {
          activeEsp32Pointer = { x: input.x, y: input.y };
          await activeEsp32Hid.moveTo(input.x, input.y);
          await activeEsp32Hid.sendCommand('press');
          return;
        }
        if (input.action === 'move') {
          if (activeEsp32PointerMode === 'abs') {
            const ax = Math.round(Math.max(0, Math.min(1, input.x)) * ESP32_MAX_ABS);
            const ay = Math.round(Math.max(0, Math.min(1, input.y)) * ESP32_MAX_ABS);
            await activeEsp32Hid.sendCommand(`abs ${ax} ${ay}`);
          } else if (activeEsp32Pointer) {
            const dx = relativePointerDelta(activeEsp32Pointer.x, input.x);
            const dy = relativePointerDelta(activeEsp32Pointer.y, input.y);
            if (dx || dy) {
              await activeEsp32Hid.sendCommand(`move ${dx} ${dy}`);
              activeEsp32Pointer = { x: input.x, y: input.y };
            }
          }
          return;
        }
        activeEsp32Pointer = null;
        await activeEsp32Hid.sendCommand('release');
        return;
      }
      if (input.type === 'scroll') {
        await activeEsp32Hid.scroll(-input.dy * 3, -input.dx * 3);
        return;
      }
      if (input.type === 'text') {
        await activeEsp32Hid.typeText(input.text);
        return;
      }
      if (input.type === 'key') {
        if (input.action === 'down') {
          await activeEsp32Hid.pressAndroidKey(input.keyCode, input.metaState);
        }
        return;
      }
      if (input.type === 'paste') {
        const clip = (await clipboard.readText()).slice(0, MAX_CLIPBOARD);
        if (clip) await activeEsp32Hid.typeText(clip);
        return;
      }
      if (input.type === 'nav') {
        await activeEsp32Hid.press(input.key === 'recents' ? 'recents' : (input.key as KeyAction));
        return;
      }
      return;
    }

    if (activeBackend === 'airplay') {
      const ble = manager.getBleHidService();
      const ios = manager.getIosBridge();
      const serial = activeDeviceSerial;
      const bleReady = manager.bleReadyFor(activeDeviceId);
      const logical = manager.iosLogicalSize(activeDeviceId);
      if (input.type === 'pointer') {
        if (input.action === 'down') {
          airplayDownAt = { x: input.x, y: input.y, ts: receivedAt };
          return;
        }
        if (input.action === 'up' && airplayDownAt) {
          const start = airplayDownAt;
          airplayDownAt = null;
          const dist = Math.hypot(input.x - start.x, input.y - start.y);
          const elapsed = Math.round(receivedAt - start.ts);
          if (dist > 0.03) {
            if (bleReady) await ble.swipe(start.x, start.y, input.x, input.y, Math.max(180, elapsed));
            else if (serial && ios.canTap) {
              await ios.swipe(
                serial,
                start.x * logical.width, start.y * logical.height,
                input.x * logical.width, input.y * logical.height,
                Math.max(180, elapsed),
              );
            }
          } else if (elapsed > 500) {
            if (bleReady) await ble.longPress(input.x, input.y, elapsed);
            else if (serial && ios.canTap) {
              await ios.swipe(
                serial,
                input.x * logical.width,
                input.y * logical.height,
                input.x * logical.width,
                input.y * logical.height,
                elapsed,
              );
            }
          } else {
            if (bleReady) await ble.tap(input.x, input.y);
            else if (serial && ios.canTap) {
              await ios.tap(serial, input.x * logical.width, input.y * logical.height);
            }
          }
        }
        return;
      }
      if (input.type === 'scroll' && bleReady) {
        await ble.scroll(-input.dy * 3);
        return;
      }
      if (input.type === 'scroll' && serial && ios.canTap) {
        const size = logical;
        await ios.swipe(serial, size.width * 0.5, size.height * 0.5, size.width * 0.5, size.height * 0.5 - input.dy * 3, 180);
        return;
      }
      if (input.type === 'text' && bleReady) {
        await ble.typeText(input.text);
        return;
      }
      if (input.type === 'key' && bleReady) {
        await ble.sendAndroidKey(input.keyCode, input.metaState, input.action);
        return;
      }
      if (input.type === 'paste' && bleReady) {
        const clip = (await clipboard.readText()).slice(0, MAX_CLIPBOARD);
        if (clip) await ble.typeText(clip);
        return;
      }
      if (input.type === 'nav') {
        if (bleReady) {
          await ble.press(input.key as KeyAction);
        } else if (serial && ios.canTap && input.key === 'home') {
          const size = logical;
          await ios.swipe(serial, size.width * 0.5, size.height * 0.975, size.width * 0.5, size.height * 0.525, 220);
        } else if (serial && ios.canTap && input.key === 'back') {
          const size = logical;
          await ios.swipe(serial, size.width * 0.015, size.height * 0.525, size.width * 0.45, size.height * 0.525, 200);
        }
      }
    }
  };
  let inputQueue: Promise<void> = Promise.resolve();
  const handleIosMirrorInput = (input: MirrorInput): Promise<void> => {
    const receivedAt = performance.now();
    const session = inputGeneration;
    const next = inputQueue.then(() => {
      if (session === inputGeneration) return processIosMirrorInput(input, receivedAt);
    });
    inputQueue = next.catch(() => undefined);
    return next;
  };

  ipcMain.handle('phone:mirror:start', async (_event, mode: unknown) => {
    if (mode !== 'phone' && mode !== 'desktop') throw new Error('Mirror mode must be phone or desktop.');
    const state = manager.getState();
    const device = state.devices.find((item) => item.id === state.activeDeviceId);
    if (!device || device.isDemo || device.status !== 'online') {
      throw new Error('The live mirror needs a connected online phone.');
    }

    await manager.stopPreview();
    await stopAllBackends();

    if (device.platform === 'android') {
      activeDeviceId = device.id;
      activeDeviceSerial = device.serial;
      activeBackend = 'scrcpy';
      liveReady = false;
      try {
        await scrcpy.start({
          serial: device.serial,
          mode: mode as MirrorMode,
          serverPath: manager.scrcpyServerPath(),
          inputMode: state.settings.androidInputMode,
        });
      } catch (error) {
        activeDeviceId = null;
        activeDeviceSerial = null;
        activeBackend = 'none';
        liveReady = false;
        throw error;
      }
      return { mode };
    }

    if (mode === 'desktop') {
      throw new Error('Desktop mode is only supported on Android phones.');
    }

    if (device.id.startsWith('ios:esp32:')) {
      const cfgId = device.id.slice('ios:esp32:'.length);
      const cfg = state.settings.esp32Devices.find((entry) => entry.id === cfgId);
      if (!cfg) throw new Error('ESP32-S3 device configuration was removed.');
      activeDeviceId = device.id;
      activeDeviceSerial = device.serial;
      activeBackend = 'esp32';
      activeEsp32PointerMode = cfg.pointerMode;
      activeEsp32Hid = new Esp32HidClient(cfg);
      try {
        await esp32Video.start(cfg);
      } catch (error) {
        activeDeviceId = null;
        activeDeviceSerial = null;
        activeBackend = 'none';
        activeEsp32Hid = null;
        liveReady = false;
        throw error;
      }
      return { mode: 'phone' as MirrorMode };
    }

    if (!airplay.probe(state.settings.airplayReceiverPath).available) {
      throw new Error(
        'iPhone live mirror requires an ESP32-S3 board or an external AirPlay receiver (brew install uxplay).',
      );
    }

    activeDeviceId = device.id;
    activeDeviceSerial = device.serial;
    activeBackend = 'airplay';
    try {
      await airplay.start({
        receiverName: `PhoneExplorer (${device.name})`,
        customPath: state.settings.airplayReceiverPath,
      });
    } catch (error) {
      activeDeviceId = null;
      activeDeviceSerial = null;
      activeBackend = 'none';
      liveReady = false;
      throw error;
    }
    return { mode: 'phone' as MirrorMode };
  });

  ipcMain.handle('phone:mirror:stop', async () => {
    await stopAllBackends();
  });

  ipcMain.on('phone:mirror:input', (_event, raw: unknown) => {
    try {
      const input = parseMirrorInput(raw);
      if (activeBackend === 'none') return;
      if (input.type === 'paste') {
        void Promise.resolve(clipboard.readText())
          .then((full) => {
            const text = full.slice(0, MAX_CLIPBOARD);
            if (!text) return;
            lastClipboard = text;
            if (activeBackend === 'scrcpy') return scrcpy.pasteText(text);
            return handleIosMirrorInput({ type: 'text', text });
          })
          .catch((error: unknown) => console.error('[mirror] paste failed', error));
        return;
      }
      if (activeBackend === 'scrcpy') {
        if (!scrcpy.active) return;
        void scrcpy.send(input).catch((error: unknown) => console.error('[mirror] input failed', error));
        return;
      }
      void handleIosMirrorInput(input).catch((error: unknown) => console.error('[mirror] ios input failed', error));
    } catch (error) {
      console.error('[mirror] rejected input:', error instanceof Error ? error.message : error);
    }
  });

  ipcMain.on('phone:mirror:capture-res', (_event, payload: MirrorCaptureResponse) => {
    if (!payload || typeof payload.requestId !== 'string') return;
    const entry = pendingCaptures.get(payload.requestId);
    if (!entry) return;
    pendingCaptures.delete(payload.requestId);
    clearTimeout(entry.timer);
    const match =
      typeof payload.dataUrl === 'string'
        ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(payload.dataUrl)
        : null;
    if (!match || payload.width <= 0 || payload.height <= 0) {
      entry.resolve(null);
      return;
    }
    entry.resolve({
      png: Buffer.from(match[1], 'base64'),
      width: payload.width,
      height: payload.height,
    });
  });

  const controller: MirrorController = {
    isActiveFor: (deviceId) =>
      liveReady &&
      activeDeviceId === deviceId &&
      (scrcpy.active || esp32Video.active || airplay.active),
    grabFrame: async () => {
      if (!liveReady || activeBackend === 'none') return null;
      const window = getWindow();
      if (!window || window.isDestroyed()) return null;
      const requestId = randomUUID();
      return await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingCaptures.delete(requestId);
          resolve(null);
        }, CAPTURE_TIMEOUT_MS);
        pendingCaptures.set(requestId, { resolve, timer });
        window.webContents.send('phone:mirror:capture-req', requestId);
      });
    },
    tap: async (nx, ny, width, height) => {
      if (activeBackend === 'scrcpy') return scrcpy.tapNormalized(nx, ny, width, height);
      if (activeBackend === 'esp32' && activeEsp32Hid) return activeEsp32Hid.tap(nx, ny);
      if (activeBackend === 'airplay') {
        const ble = manager.getBleHidService();
        if (manager.bleReadyFor(activeDeviceId)) return ble.tap(nx, ny);
        if (activeDeviceSerial && manager.getIosBridge().canTap) {
          const { width, height } = manager.iosLogicalSize(activeDeviceId);
          return manager.getIosBridge().tap(activeDeviceSerial, nx * width, ny * height);
        }
      }
      throw new Error('No live mirror touch backend active.');
    },
    longPress: async (nx, ny, durationMs, width, height) => {
      if (activeBackend === 'scrcpy') return scrcpy.longPressNormalized(nx, ny, durationMs, width, height);
      if (activeBackend === 'esp32' && activeEsp32Hid) return activeEsp32Hid.longPress(nx, ny, durationMs);
      if (activeBackend === 'airplay') {
        const ble = manager.getBleHidService();
        if (manager.bleReadyFor(activeDeviceId)) return ble.longPress(nx, ny, durationMs);
        if (activeDeviceSerial && manager.getIosBridge().canTap) {
          const { width, height } = manager.iosLogicalSize(activeDeviceId);
          return manager
            .getIosBridge()
            .swipe(activeDeviceSerial, nx * width, ny * height, nx * width, ny * height, durationMs);
        }
      }
      throw new Error('No live mirror long-press backend active.');
    },
    swipe: async (x1, y1, x2, y2, durationMs, width, height) => {
      if (activeBackend === 'scrcpy') return scrcpy.swipeNormalized(x1, y1, x2, y2, durationMs, width, height);
      if (activeBackend === 'esp32' && activeEsp32Hid) return activeEsp32Hid.swipe(x1, y1, x2, y2, durationMs);
      if (activeBackend === 'airplay') {
        const ble = manager.getBleHidService();
        if (manager.bleReadyFor(activeDeviceId)) return ble.swipe(x1, y1, x2, y2, durationMs);
        if (activeDeviceSerial && manager.getIosBridge().canTap) {
          const { width, height } = manager.iosLogicalSize(activeDeviceId);
          return manager
            .getIosBridge()
            .swipe(activeDeviceSerial, x1 * width, y1 * height, x2 * width, y2 * height, durationMs);
        }
      }
      throw new Error('No live mirror swipe backend active.');
    },
    press: async (key) => {
      if (activeBackend === 'scrcpy') {
        if (key in NAV_KEYCODES) {
          await scrcpy.pressNav(key as MirrorNavKey);
          return;
        }
        if (key === 'wake') {
          await scrcpy.send({ type: 'key', action: 'down', keyCode: ANDROID_KEYCODE_WAKEUP, metaState: 0, repeat: 0 });
          await scrcpy.send({ type: 'key', action: 'up', keyCode: ANDROID_KEYCODE_WAKEUP, metaState: 0, repeat: 0 });
          return;
        }
        throw new Error(`Unsupported mirror key action: ${key}`);
      }
      if (activeBackend === 'esp32' && activeEsp32Hid) return activeEsp32Hid.press(key);
      if (activeBackend === 'airplay') {
        const ble = manager.getBleHidService();
        if (manager.bleReadyFor(activeDeviceId)) return ble.press(key);
        if (activeDeviceSerial && manager.getIosBridge().canTap && (key === 'home' || key === 'back')) {
          return handleIosMirrorInput({ type: 'nav', key });
        }
      }
      throw new Error(`Mirror key "${key}" unavailable on active backend.`);
    },
    typeText: async (text) => {
      if (activeBackend === 'scrcpy') return scrcpy.typeText(text);
      if (activeBackend === 'esp32' && activeEsp32Hid) return activeEsp32Hid.typeText(text);
      if (activeBackend === 'airplay') {
        const ble = manager.getBleHidService();
        if (manager.bleReadyFor(activeDeviceId)) return ble.typeText(text);
      }
      throw new Error('Text typing is unavailable on the active mirror backend.');
    },
    inputEngine: () => {
      if (activeBackend === 'scrcpy') return scrcpy.activeInputEngine;
      if (activeBackend === 'esp32') return 'esp32';
      if (activeBackend === 'airplay') {
        return manager.bleReadyFor(activeDeviceId) ? 'ble-hid' : 'idb';
      }
      return 'scrcpy';
    },
    airplayStatus: () => airplay.probe(manager.getState().settings.airplayReceiverPath),
    stop: stopAllBackends,
  };

  manager.setMirrorController(controller);
  return controller;
}
