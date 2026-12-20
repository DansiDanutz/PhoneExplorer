import { describe, expect, it } from 'vitest';
import type { OcrBox, PhoneUiNode } from '../../../shared/types';
import { PhoneAutomation, type AutomationDriver } from '../automation/runner';
import { parseFlow } from '../automation/flow';

function node(label: string, center: { x: number; y: number }, extra: Partial<PhoneUiNode> = {}): PhoneUiNode {
  return {
    id: label,
    label,
    role: 'TextView',
    packageName: 'com.example',
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    center,
    clickable: true,
    enabled: true,
    selected: false,
    scrollable: false,
    ...extra,
  };
}

interface FakeOptions {
  screens: PhoneUiNode[][];
  ocr?: OcrBox[];
  uiError?: Error;
}

/** A scripted phone: each UI dump returns the next screen, the last one repeats. */
function fakeDriver({ screens, ocr = [], uiError }: FakeOptions) {
  const calls: string[] = [];
  let dumps = 0;
  const driver: AutomationDriver = {
    dumpUi: async () => {
      if (uiError) throw uiError;
      const screen = screens[Math.min(dumps, screens.length - 1)];
      dumps += 1;
      return screen;
    },
    ocrScreen: async () => ocr,
    tap: async (x, y) => void calls.push(`tap ${x.toFixed(2)},${y.toFixed(2)}`),
    longPress: async (x, y) => void calls.push(`long ${x.toFixed(2)},${y.toFixed(2)}`),
    swipe: async (x1, y1, x2, y2) => void calls.push(`swipe ${y1.toFixed(2)}->${y2.toFixed(2)} ${x1.toFixed(2)}->${x2.toFixed(2)}`),
    press: async (key) => void calls.push(`key ${key}`),
    typeText: async (text) => void calls.push(`type ${text}`),
    openApp: async (pkg) => void calls.push(`launch ${pkg}`),
    openUrl: async (url) => void calls.push(`url ${url}`),
    screenshot: async (label) => {
      calls.push(`shot ${label}`);
      return { id: `shot-${calls.length}` };
    },
    sleep: async () => undefined,
  };
  return { driver, calls };
}

describe('PhoneAutomation.snapshot', () => {
  it.each(['tapOn', 'longPressOn'] as const)('blocks repeat %s across ref and text selectors', async (action) => {
    const { driver, calls } = fakeDriver({ screens: [[
      node('Send', { x: 0.2, y: 0.3 }), node('Cancel', { x: 0.4, y: 0.5 }),
    ]] });
    const automation = new PhoneAutomation(driver);
    await automation.snapshot();
    await automation[action]({ ref: '@e1' }, { goal: 'Send' });
    await expect(automation[action]({ text: 'Send' }, { goal: 'Send' })).rejects.toThrow(/Blocked repeated/i);
    expect(calls).toHaveLength(1);
  });

  it('permits a new message beyond the first twenty layout nodes', async () => {
    const screen = (value: string) => [
      ...Array.from({ length: 22 }, () => node('', { x: 0, y: 0 }, { clickable: false })),
      node(value, { x: 0.4, y: 0.6 }), node('Send', { x: 0.8, y: 0.6 }),
    ];
    const { driver, calls } = fakeDriver({ screens: [screen('A'), screen('A'), screen('B'), screen('B')] });
    const automation = new PhoneAutomation(driver);
    await automation.tapOn({ text: 'Send' });
    await automation.tapOn({ text: 'Send' });
    expect(calls).toHaveLength(2);
  });

  it('stores refs so a later tap can use them', async () => {
    const { driver, calls } = fakeDriver({ screens: [[node('OK', { x: 0.3, y: 0.6 })]] });
    const automation = new PhoneAutomation(driver);
    const snap = await automation.snapshot();
    expect(snap.text).toContain('@e1');
    await automation.tapOn({ ref: '@e1' });
    expect(calls).toEqual(['tap 0.30,0.60']);
  });

  it('invalidates refs after an action changes the screen', async () => {
    const { driver } = fakeDriver({ screens: [[node('OK', { x: 0.3, y: 0.6 })]] });
    const automation = new PhoneAutomation(driver);
    await automation.snapshot();
    await automation.tapOn({ ref: '@e1' });
    await expect(automation.tapOn({ ref: '@e1' })).rejects.toThrow(/phone_snapshot/);
  });

  it('reports a stale ref clearly', async () => {
    const { driver } = fakeDriver({ screens: [[node('OK', { x: 0.3, y: 0.6 })]] });
    const automation = new PhoneAutomation(driver);
    await expect(automation.tapOn({ ref: '@e1' })).rejects.toThrow(/phone_snapshot/);
  });
});

describe('PhoneAutomation.tapOn', () => {
  it('taps the matching element from a fresh dump', async () => {
    const { driver, calls } = fakeDriver({ screens: [[node('Cancel', { x: 0.2, y: 0.9 }), node('Continue', { x: 0.8, y: 0.9 })]] });
    const result = await new PhoneAutomation(driver).tapOn({ text: 'continue' });
    expect(calls).toEqual(['tap 0.80,0.90']);
    expect(result.source).toBe('ui');
  });

  it('falls back to OCR when the UI tree has no match (games, canvases)', async () => {
    const ocr: OcrBox[] = [
      { text: 'PLAY', confidence: 95, x: 0.4, y: 0.5, width: 0.2, height: 0.05, center: { x: 0.5, y: 0.525 } },
    ];
    const { driver, calls } = fakeDriver({ screens: [[node('SurfaceView', { x: 0.5, y: 0.5 }, { clickable: false })]], ocr });
    const result = await new PhoneAutomation(driver).tapOn({ text: 'play' });
    expect(result.source).toBe('ocr');
    expect(calls).toEqual(['tap 0.50,0.53']);
  });

  it('falls back to OCR when the UI dump itself fails', async () => {
    const ocr: OcrBox[] = [
      { text: 'Start', confidence: 95, x: 0.4, y: 0.5, width: 0.2, height: 0.05, center: { x: 0.5, y: 0.5 } },
    ];
    const { driver, calls } = fakeDriver({ screens: [[]], ocr, uiError: new Error('empty tree') });
    await new PhoneAutomation(driver).tapOn({ text: 'start' });
    expect(calls).toEqual(['tap 0.50,0.50']);
  });

  it('reports a lost device instead of "no match" when UI and OCR both fail', async () => {
    const { driver } = fakeDriver({ screens: [[]], uiError: new Error("adb: device 'X' not found") });
    driver.ocrScreen = async () => {
      throw new Error("adb: device 'X' not found");
    };
    await expect(new PhoneAutomation(driver).tapOn({ text: 'OK' })).rejects.toThrow(/not found/);
    await expect(new PhoneAutomation(driver).tapOn({ text: 'OK' })).rejects.not.toThrow(/No element/);
  });

  it('skips the slow OCR pass when the UI tree is rich', async () => {
    const rich = Array.from({ length: 8 }, (_, i) => node(`Row ${i}`, { x: 0.5, y: i / 10 }));
    const { driver } = fakeDriver({ screens: [rich] });
    let ocrCalls = 0;
    driver.ocrScreen = async () => {
      ocrCalls += 1;
      return [];
    };
    expect(await new PhoneAutomation(driver).locate({ text: 'Missing' })).toBeNull();
    expect(ocrCalls).toBe(0);
  });

  it('throws with the visible elements when nothing matches', async () => {
    const { driver } = fakeDriver({ screens: [[node('Cancel', { x: 0.2, y: 0.9 })]] });
    await expect(new PhoneAutomation(driver).tapOn({ text: 'Pay' })).rejects.toThrow(/Cancel/);
  });
});

describe('PhoneAutomation.waitFor', () => {
  it('polls until the element appears', async () => {
    const { driver } = fakeDriver({ screens: [[], [], [node('Done', { x: 0.5, y: 0.5 })]] });
    const found = await new PhoneAutomation(driver).waitFor({ text: 'Done' }, { timeoutMs: 5000 });
    expect(found.visible).toBe(true);
    expect(found.attempts).toBe(3);
  });

  it('waits for an element to disappear', async () => {
    const spinner = node('Loading', { x: 0.5, y: 0.5 });
    const { driver } = fakeDriver({ screens: [[spinner], [spinner], []] });
    const gone = await new PhoneAutomation(driver).waitFor({ text: 'Loading' }, { gone: true, timeoutMs: 5000 });
    expect(gone.visible).toBe(false);
  });

  it('times out with a useful message', async () => {
    const { driver } = fakeDriver({ screens: [[]] });
    await expect(
      new PhoneAutomation(driver, { now: counterClock(1000) }).waitFor({ text: 'Never' }, { timeoutMs: 2500 }),
    ).rejects.toThrow(/Never.*2500 ms/);
  });
});

describe('PhoneAutomation.scrollUntilVisible', () => {
  it('swipes until the element is on screen', async () => {
    const { driver, calls } = fakeDriver({ screens: [[], [], [node('About phone', { x: 0.5, y: 0.7 })]] });
    const result = await new PhoneAutomation(driver).scrollUntilVisible({ text: 'About' }, { direction: 'down', maxSwipes: 5 });
    expect(result.swipes).toBe(2);
    expect(calls.filter((call) => call.startsWith('swipe'))).toHaveLength(2);
    // Scrolling "down" through content drags the finger upward.
    expect(calls[0]).toMatch(/^swipe 0\.7\d->0\.3\d/);
  });

  it('gives up after maxSwipes', async () => {
    const { driver } = fakeDriver({ screens: [[]] });
    await expect(
      new PhoneAutomation(driver).scrollUntilVisible({ text: 'Nope' }, { direction: 'down', maxSwipes: 2 }),
    ).rejects.toThrow(/2 swipes/);
  });
});

describe('PhoneAutomation.runFlow', () => {
  it('runs every step and reports each result', async () => {
    const { driver, calls } = fakeDriver({ screens: [[node('Wi-Fi', { x: 0.5, y: 0.3 })]] });
    const report = await new PhoneAutomation(driver).runFlow(
      parseFlow([{ launchApp: 'com.android.settings' }, { tapOn: 'Wi-Fi' }, { inputText: 'home' }, { pressKey: 'back' }]),
    );
    expect(report.passed).toBe(true);
    expect(report.steps.map((step) => step.status)).toEqual(['passed', 'passed', 'passed', 'passed']);
    expect(calls).toEqual(['launch com.android.settings', 'tap 0.50,0.30', 'type home', 'key back']);
  });

  it('stops at the first failure and captures evidence', async () => {
    const { driver, calls } = fakeDriver({ screens: [[node('Cancel', { x: 0.2, y: 0.9 })]] });
    const report = await new PhoneAutomation(driver).runFlow(
      parseFlow([{ assertVisible: 'Checkout' }, { pressKey: 'home' }]),
    );
    expect(report.passed).toBe(false);
    expect(report.steps).toHaveLength(1);
    expect(report.steps[0].status).toBe('failed');
    expect(report.failureScreenshotId).toBeDefined();
    expect(report.failureSnapshot).toContain('Cancel');
    expect(calls).not.toContain('key home');
  });

  it('fails the flow when a device action fails', async () => {
    const { driver, calls } = fakeDriver({ screens: [[node('Home', { x: 0.5, y: 0.5 })]] });
    driver.openApp = async () => {
      throw new Error('Activity not found');
    };
    const report = await new PhoneAutomation(driver).runFlow(
      parseFlow([{ launchApp: 'com.missing' }, { pressKey: 'home' }]),
    );
    expect(report.passed).toBe(false);
    expect(report.steps[0].error).toMatch(/Activity not found/);
    expect(calls).not.toContain('key home');
  });

  it('skips failing optional steps', async () => {
    const { driver } = fakeDriver({ screens: [[node('Home', { x: 0.5, y: 0.5 })]] });
    const report = await new PhoneAutomation(driver).runFlow(
      parseFlow([{ tapOn: 'Allow', optional: true }, { assertVisible: 'Home' }]),
    );
    expect(report.passed).toBe(true);
    expect(report.steps.map((step) => step.status)).toEqual(['skipped', 'passed']);
  });

  it('does not pass an absence check when the screen could not be read', async () => {
    const { driver } = fakeDriver({ screens: [[]] });
    driver.ocrScreen = async () => {
      throw new Error('tesseract missing');
    };
    const report = await new PhoneAutomation(driver).runFlow(parseFlow([{ assertNotVisible: 'Error' }]));
    expect(report.passed).toBe(false);
    expect(report.steps[0].error).toMatch(/tesseract/);
  });

  it('stops a flow that exceeds its total deadline', async () => {
    const { driver } = fakeDriver({ screens: [[]] });
    const automation = new PhoneAutomation(driver, { now: counterClock(1000), flowDeadlineMs: 2500 });
    const report = await automation.runFlow(parseFlow([{ wait: 1 }, { wait: 1 }, { wait: 1 }, { wait: 1 }]));
    expect(report.passed).toBe(false);
    expect(report.steps.at(-1)?.error).toMatch(/deadline/);
  });

  it('passes assertNotVisible only when the element is absent', async () => {
    const { driver } = fakeDriver({ screens: [[node('Error', { x: 0.5, y: 0.5 })]] });
    const report = await new PhoneAutomation(driver).runFlow(parseFlow([{ assertNotVisible: 'Error' }]));
    expect(report.passed).toBe(false);
  });
});

function counterClock(step: number): () => number {
  let t = 0;
  return () => {
    t += step;
    return t;
  };
}
