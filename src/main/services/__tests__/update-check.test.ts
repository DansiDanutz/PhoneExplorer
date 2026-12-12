import { describe, expect, test, vi } from 'vitest';
import {
  checkForUpdate,
  compareVersions,
  parseVersion,
  RELEASES_PAGE,
  type UpdateCache,
} from '../update-check';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

function memoryCache(initial: UpdateCache | null = null): {
  read: () => Promise<UpdateCache | null>;
  write: (value: UpdateCache) => Promise<void>;
  stored: () => UpdateCache | null;
} {
  let value = initial;
  return {
    read: async () => value,
    write: async (next) => {
      value = next;
    },
    stored: () => value,
  };
}

function releaseResponse(tag: string, url = `https://github.com/DansiDanutz/PhoneExplorer/releases/tag/${tag}`): Response {
  return new Response(JSON.stringify({ tag_name: tag, html_url: url }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('parseVersion', () => {
  test('accepts a leading v and pre-release suffix', () => {
    expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(parseVersion('0.4.0-beta.2')).toEqual({ major: 0, minor: 4, patch: 0, pre: ['beta', '2'] });
  });

  test('returns null for anything that is not semver', () => {
    expect(parseVersion('latest')).toBeNull();
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('')).toBeNull();
  });
});

describe('compareVersions', () => {
  test.each([
    ['0.3.0', '0.3.1', -1],
    ['0.3.0', 'v0.3.0', 0],
    ['0.10.0', '0.9.9', 1],
    ['1.0.0', '0.99.99', 1],
    ['1.0.0-beta.1', '1.0.0', -1],
    ['1.0.0-beta.2', '1.0.0-beta.10', -1],
    ['1.0.0-alpha', '1.0.0-beta', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
  ])('compare(%s, %s) = %i', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  test('returns null when either side is not a version', () => {
    expect(compareVersions('0.3.0', 'nightly')).toBeNull();
  });
});

describe('checkForUpdate', () => {
  test('reports an update when the latest release is newer', async () => {
    const cache = memoryCache();
    const fetchImpl = vi.fn(async () => releaseResponse('v0.4.0'));

    const status = await checkForUpdate({ currentVersion: '0.3.0', fetchImpl, cache, now: () => NOW });

    expect(status).toEqual({
      current: '0.3.0',
      latest: '0.4.0',
      available: true,
      url: 'https://github.com/DansiDanutz/PhoneExplorer/releases/tag/v0.4.0',
      checkedAt: NOW,
      stale: false,
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(cache.stored()).toEqual({ latest: '0.4.0', url: status?.url, checkedAt: NOW });
  });

  test('reports no update when already on the latest release', async () => {
    const fetchImpl = vi.fn(async () => releaseResponse('v0.3.0'));
    const status = await checkForUpdate({
      currentVersion: '0.3.0',
      fetchImpl,
      cache: memoryCache(),
      now: () => NOW,
    });
    expect(status?.available).toBe(false);
  });

  test('uses a fresh cache without touching the network', async () => {
    const cache = memoryCache({ latest: '0.5.0', url: RELEASES_PAGE, checkedAt: NOW - HOUR });
    const fetchImpl = vi.fn();

    const status = await checkForUpdate({ currentVersion: '0.3.0', fetchImpl, cache, now: () => NOW });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(status?.available).toBe(true);
    expect(status?.stale).toBe(false);
    expect(status?.latest).toBe('0.5.0');
  });

  test('refetches when the cache is stale or the check is forced', async () => {
    const stale = memoryCache({ latest: '0.3.0', url: RELEASES_PAGE, checkedAt: NOW - 7 * HOUR });
    const fetchImpl = vi.fn(async () => releaseResponse('v0.4.0'));
    await checkForUpdate({ currentVersion: '0.3.0', fetchImpl, cache: stale, now: () => NOW });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const fresh = memoryCache({ latest: '0.3.0', url: RELEASES_PAGE, checkedAt: NOW - HOUR });
    await checkForUpdate({ currentVersion: '0.3.0', fetchImpl, cache: fresh, now: () => NOW, force: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test('falls back to the cached answer when GitHub rate-limits', async () => {
    const cache = memoryCache({ latest: '0.4.0', url: RELEASES_PAGE, checkedAt: NOW - 7 * HOUR });
    const fetchImpl = vi.fn(async () => new Response('rate limited', { status: 403 }));

    const status = await checkForUpdate({ currentVersion: '0.3.0', fetchImpl, cache, now: () => NOW });

    expect(status?.latest).toBe('0.4.0');
    expect(status?.available).toBe(true);
    expect(status?.stale).toBe(true);
    expect(cache.stored()?.checkedAt).toBe(NOW - 7 * HOUR);
  });

  test('marks a forced check that falls back to the cache as stale, not up to date', async () => {
    const cache = memoryCache({ latest: '0.3.0', url: RELEASES_PAGE, checkedAt: NOW - 30 * 24 * HOUR });
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });

    const status = await checkForUpdate({ currentVersion: '0.3.0', fetchImpl, cache, now: () => NOW, force: true });

    expect(status).toMatchObject({ available: false, stale: true, checkedAt: NOW - 30 * 24 * HOUR });
  });

  test('returns null quietly when offline with no cache', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const status = await checkForUpdate({
      currentVersion: '0.3.0',
      fetchImpl,
      cache: memoryCache(),
      now: () => NOW,
    });
    expect(status).toBeNull();
  });

  test('ignores a malformed release payload', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ tag_name: 'nightly' }), { status: 200 }));
    const status = await checkForUpdate({
      currentVersion: '0.3.0',
      fetchImpl,
      cache: memoryCache(),
      now: () => NOW,
    });
    expect(status).toBeNull();
  });

  test('never opens a release URL outside this repository', async () => {
    const fetchImpl = vi.fn(async () => releaseResponse('v0.4.0', 'https://evil.example/download'));
    const status = await checkForUpdate({
      currentVersion: '0.3.0',
      fetchImpl,
      cache: memoryCache(),
      now: () => NOW,
    });
    expect(status?.url).toBe(RELEASES_PAGE);
  });

  test('survives a cache that cannot be read or written', async () => {
    const fetchImpl = vi.fn(async () => releaseResponse('v0.4.0'));
    const status = await checkForUpdate({
      currentVersion: '0.3.0',
      fetchImpl,
      cache: {
        read: async () => {
          throw new Error('EACCES');
        },
        write: async () => {
          throw new Error('EROFS');
        },
      },
      now: () => NOW,
    });
    expect(status?.available).toBe(true);
  });
});
