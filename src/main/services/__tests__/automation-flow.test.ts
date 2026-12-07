import { describe, expect, it } from 'vitest';
import { MAX_FLOW_STEPS, parseFlow } from '../automation/flow';

describe('parseFlow', () => {
  it('parses a Maestro-style flow', () => {
    const steps = parseFlow([
      { launchApp: 'com.android.settings' },
      { tapOn: 'Network' },
      { inputText: 'wifi' },
      { pressKey: 'back' },
      { swipe: 'up' },
      { scrollUntilVisible: { text: 'About phone' }, direction: 'down', maxSwipes: 6 },
      { assertVisible: { id: 'title' } },
      { assertNotVisible: 'Error' },
      { waitFor: 'Done', timeoutMs: 4000 },
      { openUrl: 'https://example.com' },
      { wait: 500 },
      { screenshot: 'settings' },
      { longPressOn: '@e3' },
    ]);
    expect(steps.map((step) => step.kind)).toEqual([
      'launchApp',
      'tapOn',
      'inputText',
      'pressKey',
      'swipe',
      'scrollUntilVisible',
      'assertVisible',
      'assertNotVisible',
      'waitFor',
      'openUrl',
      'wait',
      'screenshot',
      'longPressOn',
    ]);
    expect(steps[1]).toMatchObject({ kind: 'tapOn', selector: { text: 'Network' }, optional: false });
    expect(steps[5]).toMatchObject({ direction: 'down', maxSwipes: 6 });
    expect(steps[8]).toMatchObject({ timeoutMs: 4000 });
  });

  it('marks optional steps', () => {
    expect(parseFlow([{ tapOn: 'Allow', optional: true }])[0].optional).toBe(true);
  });

  it('rejects an empty or oversized flow', () => {
    expect(() => parseFlow([])).toThrow(/at least one/);
    expect(() => parseFlow(Array.from({ length: MAX_FLOW_STEPS + 1 }, () => ({ wait: 100 })))).toThrow(
      /at most/,
    );
  });

  it('rejects steps with zero or several commands', () => {
    expect(() => parseFlow([{}])).toThrow(/step 1/i);
    expect(() => parseFlow([{ tapOn: 'a', inputText: 'b' }])).toThrow(/step 1/i);
  });

  it('rejects unknown commands, keys and packages', () => {
    expect(() => parseFlow([{ shell: 'rm -rf /' }])).toThrow(/shell/);
    expect(() => parseFlow([{ pressKey: 'factory_reset' }])).toThrow(/key/);
    expect(() => parseFlow([{ launchApp: 'com.x; reboot' }])).toThrow(/package/);
  });

  it('only allows http(s) and app-scheme URLs', () => {
    expect(() => parseFlow([{ openUrl: 'javascript:alert(1)' }])).toThrow(/URL/);
    expect(() => parseFlow([{ openUrl: 'file:///sdcard/x' }])).toThrow(/URL/);
    expect(parseFlow([{ openUrl: 'myapp://home' }])[0]).toMatchObject({ url: 'myapp://home' });
  });

  it('bounds waits and timeouts', () => {
    expect(() => parseFlow([{ wait: 60_000 }])).toThrow(/wait/);
    expect(() => parseFlow([{ waitFor: 'x', timeoutMs: 999_999 }])).toThrow(/timeoutMs/);
  });

  it('accepts normalized swipe coordinates', () => {
    expect(parseFlow([{ swipe: { x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2 } }])[0]).toMatchObject({
      kind: 'swipe',
      from: { x: 0.5, y: 0.8 },
      to: { x: 0.5, y: 0.2 },
    });
    expect(() => parseFlow([{ swipe: { x1: 2, y1: 0, x2: 0, y2: 0 } }])).toThrow(/x1/);
  });
});

describe('parseFlow hardening', () => {
  it('blocks android-app intent URIs', () => {
    expect(() => parseFlow([{ openUrl: 'android-app://com.evil/#Intent;end' }])).toThrow(/not allowed/);
  });

  it('rejects modifiers on commands that ignore them', () => {
    expect(() => parseFlow([{ tapOn: 'x', timeoutMs: 5 }])).toThrow(/timeoutMs/);
    expect(() => parseFlow([{ waitFor: 'x', maxSwipes: 2 }])).toThrow(/maxSwipes/);
    expect(parseFlow([{ waitFor: 'x', timeoutMs: 500, optional: true }])[0]).toMatchObject({ timeoutMs: 500 });
  });
});
