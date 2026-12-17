import { describe, expect, it } from 'vitest';
import {
  computePointerDelta,
  detectPointerDisc,
  rgbaToGray,
  type GrayFrame,
} from '../ios-pointer';

function makeFrame(width: number, height: number, fill = 20): GrayFrame {
  const data = new Uint8Array(width * height);
  data.fill(fill);
  return { width, height, data };
}

function drawDisc(frame: GrayFrame, cx: number, cy: number, radius: number, luma = 210): void {
  const r2 = radius * radius;
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(frame.height - 1, Math.ceil(cy + radius)); y += 1) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(frame.width - 1, Math.ceil(cx + radius)); x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) {
        frame.data[y * frame.width + x] = luma;
      }
    }
  }
}

describe('ios-pointer visual calibration', () => {
  it('converts RGBA buffers to grayscale luma cleanly', () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
    const gray = rgbaToGray(rgba, 2, 1);
    expect(gray.width).toBe(2);
    expect(gray.height).toBe(1);
    expect(gray.data[0]).toBe(76);
    expect(gray.data[1]).toBe(149);
  });

  it('detects the AssistiveTouch pointer disc accurately while masking previous and home positions', () => {
    const w = 360;
    const h = 780;
    const before = makeFrame(w, h, 30);
    // Old disc near previous position (0.48, 0.50) and home corner artifact (0.12, 0.02)
    drawDisc(before, 0.48 * w, 0.5 * h, 8, 220);
    drawDisc(before, 0.12 * w, 0.02 * h, 6, 200);

    const after = makeFrame(w, h, 30);
    // New disc moved to (0.52, 0.53)
    drawDisc(after, 0.52 * w, 0.53 * h, 8, 220);

    const hit = detectPointerDisc(
      before,
      after,
      { x: 0.5, y: 0.52 },
      { previousNorm: { x: 0.48, y: 0.5 } },
    );

    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(0.52, 2);
    expect(hit!.y).toBeCloseTo(0.53, 2);
    expect(hit!.confidence).toBeGreaterThan(0.7);
  });

  it('rejects H.264 compression halos via stricter second pass and isolates the disc', () => {
    const w = 360;
    const h = 780;
    const before = makeFrame(w, h, 40);
    const after = makeFrame(w, h, 40);
    // Add subtle +/- 20 compression artifact spread across a wide 60px region
    for (let y = 260; y < 340; y += 1) {
      for (let x = 140; x < 220; x += 1) {
        after.data[y * w + x] = 60;
      }
    }
    // Actual pointer disc is high-contrast (+170 luma)
    drawDisc(after, 0.5 * w, 0.38 * h, 8, 210);

    const hit = detectPointerDisc(before, after, { x: 0.5, y: 0.38 });
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(0.5, 2);
    expect(hit!.y).toBeCloseTo(0.38, 2);
  });

  it('computes bounded deltas and signals alignment within tolerance', () => {
    const aligned = computePointerDelta({ x: 0.5, y: 0.5 }, { x: 0.506, y: 0.495 });
    expect(aligned.aligned).toBe(true);
    expect(aligned.dxNorm).toBe(0);
    expect(aligned.dyNorm).toBe(0);

    const step = computePointerDelta({ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.9 }, 0.25);
    expect(step.aligned).toBe(false);
    expect(step.dxNorm).toBe(0.25);
    expect(step.dyNorm).toBe(0.25);
  });
});
