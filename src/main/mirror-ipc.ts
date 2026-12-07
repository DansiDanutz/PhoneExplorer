import { clipboard, ipcMain, type BrowserWindow } from 'electron';
import type { MirrorEvent, MirrorMode } from '../shared/mirror-keys';
import type { DeviceManager } from './services/manager';
import { parseMirrorInput } from './services/mirror-input';
import { ScrcpyMirror } from './services/scrcpy-mirror';

/**
 * IPC for the live scrcpy mirror. Video packets go to the window on
 * `phone:mirror`; input arrives fire-and-forget on `phone:mirror:input` so a
 * mouse drag is not slowed down by a round trip per event.
 */

const MAX_CLIPBOARD = 100_000;

interface MirrorIpcOptions {
  manager: DeviceManager;
  getWindow: () => BrowserWindow | null;
}

export function registerMirrorIpc({ manager, getWindow }: MirrorIpcOptions): { stop: () => Promise<void> } {
  let lastClipboard = '';
  const emit = (event: MirrorEvent): void => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send('phone:mirror', event);
  };
  const mirror: ScrcpyMirror = new ScrcpyMirror({
    onStatus: (status, message, codec) =>
      emit({ kind: 'status', status, mode: mirror.mode, ...(message ? { message } : {}), ...(codec !== undefined ? { codec } : {}) }),
    onVideo: (packet) => emit({ kind: 'video', packet }),
    onClipboard: (text) => {
      // Phone → Mac clipboard, so copying on the phone pastes on the Mac.
      if (text.length > MAX_CLIPBOARD || text === lastClipboard) return;
      lastClipboard = text;
      clipboard.writeText(text);
    },
    onLog: (line) => {
      if (/error|exception|fail|denied|display/i.test(line)) console.error(`[mirror] ${line}`);
    },
  });

  ipcMain.handle('phone:mirror:start', async (_event, mode: unknown) => {
    if (mode !== 'phone' && mode !== 'desktop') throw new Error('Mirror mode must be phone or desktop.');
    const state = manager.getState();
    const device = state.devices.find((item) => item.id === state.activeDeviceId);
    if (!device || device.isDemo || device.platform !== 'android' || device.status !== 'online') {
      throw new Error('The live mirror needs a connected Android phone.');
    }
    // The screenshot preview competes for adb bandwidth; video replaces it.
    await manager.stopPreview();
    await mirror.start({ serial: device.serial, mode: mode as MirrorMode, serverPath: manager.scrcpyServerPath() });
    return { mode };
  });

  ipcMain.handle('phone:mirror:stop', async () => {
    await mirror.stop();
  });

  ipcMain.on('phone:mirror:input', (_event, raw: unknown) => {
    try {
      const input = parseMirrorInput(raw);
      if (!mirror.active) return;
      if (input.type === 'paste') {
        void Promise.resolve(clipboard.readText())
          .then((full) => {
            const text = full.slice(0, MAX_CLIPBOARD);
            if (!text) return;
            lastClipboard = text;
            return mirror.pasteText(text);
          })
          .catch((error: unknown) => console.error('[mirror] paste failed', error));
        return;
      }
      void mirror.send(input).catch((error: unknown) => console.error('[mirror] input failed', error));
    } catch (error) {
      console.error('[mirror] rejected input:', error instanceof Error ? error.message : error);
    }
  });

  return { stop: () => mirror.stop() };
}
