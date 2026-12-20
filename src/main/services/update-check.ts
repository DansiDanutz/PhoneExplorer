import type { UpdateStatus } from '../../shared/types';

/**
 * Notify-only update check against GitHub Releases. It never downloads or
 * installs anything: when a newer release exists the renderer shows a button
 * that opens the release page.
 */

export const LATEST_RELEASE_API =
  'https://api.github.com/repos/DansiDanutz/PhoneExplorer/releases/latest';
export const RELEASES_PAGE = 'https://github.com/DansiDanutz/PhoneExplorer/releases/latest';
const RELEASE_URL_PREFIX = 'https://github.com/DansiDanutz/PhoneExplorer/releases/';

export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 8000;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

export interface UpdateCache {
  latest: string;
  url: string;
  checkedAt: number;
}

export interface UpdateCacheStore {
  read(): Promise<UpdateCache | null>;
  write(value: UpdateCache): Promise<void>;
}

export interface CheckOptions {
  currentVersion: string;
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  cache: UpdateCacheStore;
  now?: () => number;
  force?: boolean;
  ttlMs?: number;
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(raw: string): ParsedVersion | null {
  const match = VERSION_PATTERN.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

function sign(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

function comparePreIdentifier(a: string, b: string): -1 | 0 | 1 {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return sign(Number(a) - Number(b));
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePre(a: string[], b: string[]): -1 | 0 | 1 {
  // A release outranks any pre-release of the same version.
  if (a.length === 0 || b.length === 0) return sign(b.length - a.length);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const result = comparePreIdentifier(a[index], b[index]);
    if (result !== 0) return result;
  }
  return sign(a.length - b.length);
}

/** Semver order of two versions; null when either is not a version. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  return (
    sign(left.major - right.major) ||
    sign(left.minor - right.minor) ||
    sign(left.patch - right.patch) ||
    comparePre(left.pre, right.pre)
  );
}

function normalise(version: string): string {
  return version.trim().replace(/^v/, '');
}

function safeReleaseUrl(url: unknown): string {
  return typeof url === 'string' && url.startsWith(RELEASE_URL_PREFIX) ? url : RELEASES_PAGE;
}

function toStatus(currentVersion: string, cache: UpdateCache, stale: boolean): UpdateStatus {
  return {
    current: currentVersion,
    latest: cache.latest,
    available: compareVersions(cache.latest, currentVersion) === 1,
    url: safeReleaseUrl(cache.url),
    checkedAt: cache.checkedAt,
    stale,
  };
}

async function readCache(store: UpdateCacheStore): Promise<UpdateCache | null> {
  try {
    return await store.read();
  } catch (error) {
    console.warn('[update-check] cache read failed', error);
    return null;
  }
}

async function fetchLatest(options: CheckOptions, checkedAt: number): Promise<UpdateCache | null> {
  try {
    const response = await options.fetchImpl(LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `PhoneExplorer/${options.currentVersion}`,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.warn(`[update-check] GitHub answered ${response.status}`);
      return null;
    }
    const body = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
    if (typeof body.tag_name !== 'string' || !parseVersion(body.tag_name)) {
      console.warn('[update-check] latest release has no semver tag');
      return null;
    }
    return { latest: normalise(body.tag_name), url: safeReleaseUrl(body.html_url), checkedAt };
  } catch (error) {
    console.warn('[update-check] check failed', error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Returns the update status, from a fresh cache when possible. Offline,
 * rate-limited or malformed answers fall back to the last cached result,
 * marked stale, or null when there is none. Never throws.
 */
export async function checkForUpdate(options: CheckOptions): Promise<UpdateStatus | null> {
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? CACHE_TTL_MS;
  const cached = await readCache(options.cache);

  if (!options.force && cached && now() - cached.checkedAt < ttl) {
    return toStatus(options.currentVersion, cached, false);
  }

  const fresh = await fetchLatest(options, now());
  if (!fresh) return cached ? toStatus(options.currentVersion, cached, true) : null;

  try {
    await options.cache.write(fresh);
  } catch (error) {
    console.warn('[update-check] cache write failed', error);
  }
  return toStatus(options.currentVersion, fresh, false);
}
