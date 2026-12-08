import { describe, expect, test } from 'vitest';
import { applyStarGate, STAR_GOAL } from './star-gate.mjs';

const LOCKED = `# Title

<!-- download:start -->
locked badge
<!-- download:end -->

rest of the README
`;

describe('applyStarGate', () => {
  test('keeps the README unchanged below the star goal', () => {
    // Arrange
    const stars = STAR_GOAL - 1;

    // Act
    const result = applyStarGate(LOCKED, stars);

    // Assert
    expect(result).toBe(LOCKED);
  });

  test('swaps in the download link once the goal is reached', () => {
    const result = applyStarGate(LOCKED, STAR_GOAL);

    expect(result).toContain('releases/latest');
    expect(result).toContain('Download for Mac');
    expect(result).not.toContain('locked badge');
    expect(result).toContain('rest of the README');
  });

  test('is idempotent once unlocked', () => {
    const once = applyStarGate(LOCKED, STAR_GOAL + 5);

    expect(applyStarGate(once, STAR_GOAL + 6)).toBe(once);
  });

  test('throws when the README has no download markers', () => {
    expect(() => applyStarGate('# no markers', STAR_GOAL)).toThrow(/download markers/);
  });

  test('throws on a star count that is not a whole number', () => {
    expect(() => applyStarGate(LOCKED, Number.NaN)).toThrow(/star count/);
    expect(() => applyStarGate(LOCKED, -1)).toThrow(/star count/);
  });
});
