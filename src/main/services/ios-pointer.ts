/**
 * Clean-room visual AssistiveTouch pointer tracking for relative iOS HID
 * (macOS BLE HOGP and relative ESP32-S3 HID). Compares before/after grayscale
 * screen captures to locate the circular AssistiveTouch disc and compute
 * micro-correction deltas before clicking.
 */

export interface GrayFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface PointerDetectionOptions {
  /** Normalized position of the pointer in the `before` frame to mask out. */
  previousNorm?: { x: number; y: number };
  /** Minimum luma delta (0..255) considered changed; defaults to 16. */
  threshold?: number;
}

export interface PointerDetectionResult {
  x: number;
  y: number;
  confidence: number;
}

const SEARCH_HALF_WIDTH_RATIO = 0.125;
const PREVIOUS_MASK_RATIO = 0.035;
const MIN_DISC_WIDTH_RATIO = 0.015;
const MAX_DISC_WIDTH_RATIO = 0.095;
const ALIGN_TOLERANCE_NORM = 0.012;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Convert an RGBA buffer into a 1-byte-per-pixel BT.601 grayscale frame. */
export function rgbaToGray(rgba: Uint8Array, width: number, height: number): GrayFrame {
  const pixelCount = width * height;
  if (rgba.length < pixelCount * 4) {
    throw new Error(`Expected at least ${pixelCount * 4} RGBA bytes, got ${rgba.length}.`);
  }
  const data = new Uint8Array(pixelCount);
  for (let i = 0, p = 0; i < pixelCount; i += 1, p += 4) {
    data[i] = (77 * rgba[p]! + 150 * rgba[p + 1]! + 29 * rgba[p + 2]!) >> 8;
  }
  return { width, height, data };
}

interface BoxStats {
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  sumX: number;
  sumY: number;
  sumDelta: number;
}

function scanDiffBox(
  before: GrayFrame,
  after: GrayFrame,
  expectedNorm: { x: number; y: number },
  threshold: number,
  previousNorm?: { x: number; y: number },
): BoxStats {
  const w = before.width;
  const h = before.height;
  const reach = Math.max(8, Math.floor(w * SEARCH_HALF_WIDTH_RATIO));
  const cx = Math.floor(clamp01(expectedNorm.x) * w);
  const cy = Math.floor(clamp01(expectedNorm.y) * h);
  const left = Math.max(0, cx - reach);
  const top = Math.max(0, cy - reach);
  const right = Math.min(w, cx + reach);
  const bottom = Math.min(h, cy + reach);

  const corner = {
    left: Math.floor(w * 0.08),
    right: Math.floor(w * 0.18),
    bottom: Math.floor(h * 0.04),
  };

  const prevReach = Math.max(4, Math.floor(w * PREVIOUS_MASK_RATIO));
  const prevMask = previousNorm
    ? {
        left: clamp01(previousNorm.x) * w - prevReach,
        right: clamp01(previousNorm.x) * w + prevReach,
        top: clamp01(previousNorm.y) * h - prevReach,
        bottom: clamp01(previousNorm.y) * h + prevReach,
      }
    : null;

  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  let sumDelta = 0;

  for (let py = top; py < bottom; py += 1) {
    const rowOffset = py * w;
    for (let px = left; px < right; px += 1) {
      if (py < corner.bottom && px >= corner.left && px < corner.right) continue;
      if (
        prevMask &&
        px >= prevMask.left &&
        px < prevMask.right &&
        py >= prevMask.top &&
        py < prevMask.bottom
      ) {
        continue;
      }
      const delta = Math.abs(before.data[rowOffset + px]! - after.data[rowOffset + px]!);
      if (delta <= threshold) continue;
      count += 1;
      sumX += px;
      sumY += py;
      sumDelta += delta;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }

  return { count, minX, minY, maxX, maxY, sumX, sumY, sumDelta };
}

function validateDisc(stats: BoxStats, width: number): PointerDetectionResult | null {
  if (stats.count < 4 || stats.maxX < stats.minX || stats.maxY < stats.minY) return null;
  const spanW = stats.maxX - stats.minX + 1;
  const spanH = stats.maxY - stats.minY + 1;
  const minDim = Math.max(3, Math.floor(width * MIN_DISC_WIDTH_RATIO));
  const maxDim = Math.ceil(width * MAX_DISC_WIDTH_RATIO);
  if (spanW < minDim || spanH < minDim || spanW > maxDim || spanH > maxDim) {
    return null;
  }
  const aspect = spanW / Math.max(1, spanH);
  if (aspect < 0.45 || aspect > 2.2) {
    return null;
  }
  const avgDelta = stats.sumDelta / stats.count;
  const compactness = stats.count / Math.max(1, spanW * spanH);
  const confidence = Math.max(
    0.2,
    Math.min(0.99, Number(((Math.min(1, avgDelta / 80) * 0.6 + Math.min(1, compactness / 0.6) * 0.4)).toFixed(3))),
  );
  return { x: stats.sumX / stats.count, y: stats.sumY / stats.count, confidence };
}

/**
 * Locate the AssistiveTouch pointer disc near `expectedNorm` by comparing two
 * grayscale frames captured before and after a relative HID pointer move.
 */
export function detectPointerDisc(
  before: GrayFrame,
  after: GrayFrame,
  expectedNorm: { x: number; y: number },
  options: PointerDetectionOptions = {},
): PointerDetectionResult | null {
  if (before.width <= 0 || before.height <= 0) return null;
  if (before.width !== after.width || before.height !== after.height) return null;
  if (before.data.length !== before.width * before.height) return null;
  if (after.data.length !== after.width * after.height) return null;

  const baseThreshold = options.threshold ?? 16;
  const first = scanDiffBox(before, after, expectedNorm, baseThreshold, options.previousNorm);
  if (first.count === 0) return null;

  const spanW = first.maxX - first.minX + 1;
  const spanH = first.maxY - first.minY + 1;
  const maxDim = Math.ceil(before.width * MAX_DISC_WIDTH_RATIO);

  let chosen = first;
  if (spanW > maxDim || spanH > maxDim) {
    // Re-threshold aggressively to filter out H.264 compression halos around text.
    const stricter = Math.max(baseThreshold + 18, 34);
    chosen = scanDiffBox(before, after, expectedNorm, stricter, options.previousNorm);
  }

  const disc = validateDisc(chosen, before.width);
  if (!disc) return null;

  return {
    x: Number((disc.x / before.width).toFixed(4)),
    y: Number((disc.y / before.height).toFixed(4)),
    confidence: disc.confidence,
  };
}

/**
 * Compute normalized pointer micro-correction delta toward `target` and
 * whether the pointer is already aligned within tolerance (`0.012`).
 */
export function computePointerDelta(
  actual: { x: number; y: number },
  target: { x: number; y: number },
  maxStepNorm = 0.25,
): { dxNorm: number; dyNorm: number; aligned: boolean } {
  const rawDx = clamp01(target.x) - clamp01(actual.x);
  const rawDy = clamp01(target.y) - clamp01(actual.y);
  const aligned =
    Math.abs(rawDx) <= ALIGN_TOLERANCE_NORM && Math.abs(rawDy) <= ALIGN_TOLERANCE_NORM;
  const stepCap = Math.max(0.02, Math.abs(maxStepNorm));
  return {
    dxNorm: aligned ? 0 : Math.max(-stepCap, Math.min(stepCap, rawDx)),
    dyNorm: aligned ? 0 : Math.max(-stepCap, Math.min(stepCap, rawDy)),
    aligned,
  };
}
