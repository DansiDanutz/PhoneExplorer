import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import type { UpdateStatus } from '../shared/types';
import {
  checkForUpdate,
  RELEASES_PAGE,
  type UpdateCache,
  type UpdateCacheStore,
} from './services/update-check';

const CACHE_FILE = 'update-check.json';
// Dev-only override so the button can be seen without a real newer release:
// PHONEEXPLORER_FAKE_LATEST=v9.9.9 npm run dev
const FAKE_LATEST_ENV = 'PHONEEXPLORER_FAKE_LATEST';

interface UpdateIpcOptions {
  getWindow: () => BrowserWindow | null;
  /** False in screenshot/e2e runs: no network check, status stays null. */
  checkOnLaunch: boolean;
}

export interface UpdateHandle {
  /** Forced check from the menu; tells the user the result either way. */
  checkFromMenu(): Promise<void>;
}

function fileCache(path: string): UpdateCacheStore {
  return {
    read: async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(path, 'utf8')) as Partial<UpdateCache>;
        if (
          typeof parsed.latest !== 'string' ||
          typeof parsed.url !== 'string' ||
          typeof parsed.checkedAt !== 'number'
        ) {
          return null;
        }
        return { latest: parsed.latest, url: parsed.url, checkedAt: parsed.checkedAt };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    write: (value) => fs.writeFile(path, JSON.stringify(value), 'utf8'),
  };
}

function fakeFetch(tag: string): (input: string) => Promise<Response> {
  return async () =>
    new Response(JSON.stringify({ tag_name: tag, html_url: RELEASES_PAGE }), { status: 200 });
}

function menuMessage(status: UpdateStatus | null): string {
  if (!status) return "Couldn't reach GitHub to check for updates. Try again later.";
  if (status.stale) {
    const when = new Date(status.checkedAt).toLocaleString();
    return status.available
      ? `Couldn't reach GitHub just now. When last checked (${when}), PhoneExplorer ${status.latest} was available. You have ${status.current}.`
      : `Couldn't reach GitHub to check for updates. The last successful check was ${when}. Try again later.`;
  }
  return status.available
    ? `PhoneExplorer ${status.latest} is available. You have ${status.current}.`
    : `You're up to date. PhoneExplorer ${status.current} is the latest version.`;
}

export function registerUpdateIpc({ getWindow, checkOnLaunch }: UpdateIpcOptions): UpdateHandle {
  const fakeLatest = app.isPackaged ? undefined : process.env[FAKE_LATEST_ENV];
  const cache = fileCache(join(app.getPath('userData'), CACHE_FILE));
  const fetchImpl = fakeLatest ? fakeFetch(fakeLatest) : (input: string, init?: RequestInit) => fetch(input, init);
  // A faked release never touches the network, so screenshot runs may use it.
  const shouldCheck = checkOnLaunch || Boolean(fakeLatest);
  let latest: UpdateStatus | null = null;
  let pending: Promise<UpdateStatus | null> | null = null;

  const run = (force: boolean): Promise<UpdateStatus | null> => {
    pending = checkForUpdate({
      currentVersion: app.getVersion(),
      fetchImpl,
      // A faked release must not poison the real cache.
      cache: fakeLatest ? { read: async () => null, write: async () => undefined } : cache,
      force,
    }).then((status) => {
      latest = status;
      const window = getWindow();
      if (status && window && !window.isDestroyed()) window.webContents.send('phone:update', status);
      return status;
    });
    return pending;
  };

  ipcMain.handle('phone:update:status', () =>
    shouldCheck ? (latest ?? pending ?? run(false)) : latest,
  );
  ipcMain.handle('phone:update:open', async () => {
    await shell.openExternal(latest?.url ?? RELEASES_PAGE);
  });

  // Never block startup: the first check runs in the background.
  if (shouldCheck) void run(false);

  return {
    checkFromMenu: async () => {
      const status = await run(true);
      const window = getWindow();
      const message = menuMessage(status);
      const buttons = status?.available ? ['Open release page', 'Later'] : ['OK'];
      const options = { type: 'info' as const, message, buttons, defaultId: 0, cancelId: buttons.length - 1 };
      const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
      if (status?.available && result.response === 0) await shell.openExternal(status.url);
    },
  };
}
