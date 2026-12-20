import { afterEach, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
vi.mock('electron', () => ({ app: {}, dialog: {}, nativeImage: {}, shell: {} }));
import { DeviceManager } from '../manager';

let root = '';
let tempRoot = '';
afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  root = '';
  tempRoot = '';
});

function libraryManager(dir: string, extra: Record<string, unknown> = {}): DeviceManager {
  const manager = Object.create(DeviceManager.prototype) as DeviceManager;
  Object.assign(manager, {
    ensureScreenshotDir: async () => dir,
    screenshotFromPath: (_path: string, meta: object) => meta,
    thumbnailCache: new Map(),
    indexQueue: Promise.resolve(),
    settings: { libraryRetentionDays: 0 },
    log: () => undefined,
    ...extra,
  });
  return manager;
}

it('keeps the newest recording first and pages older captures', async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'phone-library-test-'));
  await fs.mkdir(join(root, '2026-11-17'));
  await fs.mkdir(join(root, '2026-11-23'));
  await Promise.all(Array.from({ length: 170 }, (_, i) => fs.writeFile(join(root, '2026-11-17', `old-${i}.png`), 'fixture')));
  const id = '2026-11-23/new-recording.png';
  await fs.writeFile(join(root, id), 'fixture');
  const manager = libraryManager(root, {
    readScreenshotIndex: async () => ({
      items: [
        {
          id: '2026-11-23/new-recording.png',
          createdAt: Date.now() + 10000,
          width: 1,
          height: 1,
          deviceName: 'Recording',
          platform: 'android',
        },
      ],
    }),
  });

  const first = await manager.listScreenshots();
  expect(first[0].id).toBe(id);
  expect(first).toHaveLength(120);

  const second = await manager.listScreenshots({ offset: 120, limit: 100 });
  expect(second).toHaveLength(51);
  expect(second.map((shot) => shot.id)).not.toContain(id);
  expect(new Set([...first, ...second].map((shot) => shot.id)).size).toBe(171);

  const picked = await manager.listScreenshots({ ids: [id, '2026-11-17/old-3.png'] });
  expect(picked.map((shot) => shot.id).sort()).toEqual(['2026-11-17/old-3.png', id]);
});

it('prunes screenshots, recording frames, recordings and index entries older than the retention setting', async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'phone-library-retention-'));
  const now = Date.now();
  const old = new Date(now - 40 * 24 * 60 * 60 * 1000);
  const fresh = new Date(now);
  await fs.mkdir(join(root, '2026-01-01'));
  await fs.writeFile(join(root, '2026-01-01', 'old.png'), 'x');
  await fs.utimes(join(root, '2026-01-01', 'old.png'), old, old);
  await fs.writeFile(join(root, 'fresh.png'), 'x');
  await fs.utimes(join(root, 'fresh.png'), fresh, fresh);
  const frames = join(root, 'Recordings', 'frames-1');
  await fs.mkdir(frames, { recursive: true });
  await fs.writeFile(join(frames, 'frame-001.jpg'), 'x');
  await fs.utimes(join(frames, 'frame-001.jpg'), old, old);
  await fs.utimes(frames, old, old);
  await fs.writeFile(join(root, 'Recordings', 'Recording-old.mp4'), 'x');
  await fs.utimes(join(root, 'Recordings', 'Recording-old.mp4'), old, old);
  await fs.writeFile(join(root, 'Recordings', 'Recording-new.mp4'), 'x');
  await fs.utimes(join(root, 'Recordings', 'Recording-new.mp4'), fresh, fresh);
  await fs.writeFile(
    join(root, 'index.json'),
    JSON.stringify({
      version: 1,
      items: [
        { id: '2026-01-01/old.png', createdAt: old.getTime(), width: 1, height: 1, deviceName: 'Phone', platform: 'android' },
        { id: 'fresh.png', createdAt: now, width: 1, height: 1, deviceName: 'Phone', platform: 'android' },
      ],
    }),
  );
  const manager = libraryManager(root, { settings: { libraryRetentionDays: 30 } });

  const removed = await manager.pruneScreenshotLibrary(now);
  expect(removed).toBe(3);
  await expect(fs.stat(join(root, '2026-01-01'))).rejects.toThrow();
  await expect(fs.stat(frames)).rejects.toThrow();
  await expect(fs.stat(join(root, 'Recordings', 'Recording-old.mp4'))).rejects.toThrow();
  await expect(fs.stat(join(root, 'fresh.png'))).resolves.toBeTruthy();
  await expect(fs.stat(join(root, 'Recordings', 'Recording-new.mp4'))).resolves.toBeTruthy();
  const index = JSON.parse(await fs.readFile(join(root, 'index.json'), 'utf8')) as { items: Array<{ id: string }> };
  expect(index.items.map((item) => item.id)).toEqual(['fresh.png']);

  // Retention 0 (keep forever) is a no-op.
  const keepAll = libraryManager(root, { settings: { libraryRetentionDays: 0 } });
  expect(await keepAll.pruneScreenshotLibrary(now + 999 * 86_400_000)).toBe(0);
});
