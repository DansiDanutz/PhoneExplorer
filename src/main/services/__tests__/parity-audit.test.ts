import { describe, expect, test } from 'vitest';
import type { AppState, DeviceInfo } from '../../../shared/types';
import type { AuditReport, AuditSpec } from '../audit-runner';
import { compareAuditReports, runParityAudit } from '../parity-audit';

function makeReport(overrides: Partial<AuditReport> = {}): AuditReport {
  return {
    specName: 'checkout-smoke',
    serial: 'dev-1',
    startedAt: '2026-12-17T00:00:00.000Z',
    finishedAt: '2026-12-17T00:00:01.000Z',
    durationMs: 500,
    outputDir: null,
    steps: [
      { index: 0, name: 'open home', action: 'launch', ok: true, optional: false, durationMs: 100 },
      { index: 1, name: 'tap pay', action: 'tap_text', ok: true, optional: false, durationMs: 150 },
    ],
    cdp: null,
    backend: null,
    scorecard: {
      overall: 10,
      passed: true,
      uiFlow: 10,
      cdpHealth: null,
      layoutIntegrity: 10,
      backendIntegrity: null,
      counts: {
        requiredTotal: 2,
        requiredPassed: 2,
        optionalTotal: 0,
        optionalPassed: 0,
        consoleErrors: 0,
        consoleWarnings: 0,
        exceptions: 0,
        failedRequests: 0,
        ignoredFailedRequests: 0,
        webSockets: 0,
        webSocketErrors: 0,
        horizontalOverflows: 0,
        backendUnexpectedErrors: 0,
      },
    },
    ...overrides,
  };
}

function makeDevice(platform: 'android' | 'ios', id: string): DeviceInfo {
  return {
    id,
    serial: id,
    name: platform === 'android' ? 'Galaxy S24+' : 'iPhone 16 Pro',
    platform,
    connection: 'usb',
    model: platform === 'android' ? 'SM-S926B' : 'iPhone17,1',
    modelId: platform === 'android' ? 'galaxy-s24' : 'iphone-16-pro',
    osVersion: platform === 'android' ? '15' : '18.3',
    status: 'online',
    isDemo: false,
    resolution: { width: 1080, height: 2400 },
    battery: 90,
    hint: null,
    controlEngine: platform === 'android' ? 'uhid' : 'esp32',
    capabilities: {
      mirror: true,
      input: true,
      store: true,
      launch: true,
      installFile: false,
      installedApps: true,
    },
  };
}

describe('compareAuditReports & runParityAudit', () => {
  test('scores identical passing reports at 10 with zero divergences', () => {
    const androidReport = makeReport({ serial: 'android-1' });
    const iosReport = makeReport({ serial: 'ios-1' });

    const parity = compareAuditReports(androidReport, iosReport, {
      specName: 'checkout-smoke',
      androidDevice: { id: 'android:1', serial: 'android-1', name: 'Galaxy' },
      iosDevice: { id: 'ios:1', serial: 'ios-1', name: 'iPhone' },
    });

    expect(parity.parityScore).toBe(10);
    expect(parity.passed).toBe(true);
    expect(parity.divergences).toHaveLength(0);
  });

  test('flags step pass/fail mismatch and score gap cleanly', () => {
    const androidReport = makeReport();
    const iosReport = makeReport({
      steps: [
        { index: 0, name: 'open home', action: 'launch', ok: true, optional: false, durationMs: 100 },
        {
          index: 1,
          name: 'tap pay',
          action: 'tap_text',
          ok: false,
          optional: false,
          durationMs: 150,
          error: 'Button clipped',
        },
      ],
      scorecard: {
        ...makeReport().scorecard,
        overall: 6.5,
        passed: false,
        counts: { ...makeReport().scorecard.counts, requiredPassed: 1, horizontalOverflows: 1 },
      },
    });

    const parity = compareAuditReports(androidReport, iosReport, {
      specName: 'checkout-smoke',
      androidDevice: { id: 'android:1', serial: 'android-1', name: 'Galaxy' },
      iosDevice: { id: 'ios:1', serial: 'ios-1', name: 'iPhone' },
    });

    expect(parity.passed).toBe(false);
    expect(parity.parityScore).toBe(5.5);
    expect(parity.divergences.map((d) => d.code)).toEqual([
      'STEP_PASS_MISMATCH',
      'OVERALL_SCORE_GAP',
      'LAYOUT_OVERFLOW_MISMATCH',
    ]);
  });

  test('runs sequential Android + iOS audits and restores active device', async () => {
    const android = makeDevice('android', 'android:R3C');
    const ios = makeDevice('ios', 'ios:esp32:lab');
    const selected: string[] = [];
    let activeDeviceId = android.id;

    const fakeManager = {
      getState: () =>
        ({
          activeDeviceId,
          devices: [android, ios],
        }) as unknown as AppState,
      selectDevice: async (id: string) => {
        selected.push(id);
        activeDeviceId = id;
        return fakeManager.getState();
      },
      runAudit: async () => ({
        report: makeReport({ serial: activeDeviceId }),
        loop: null,
        published: null,
      }),
    };

    const spec: AuditSpec = {
      name: 'parity-check',
      appPackage: 'com.example.app',
      steps: [{ action: 'screenshot', capture: 'home' }],
    };

    const result = await runParityAudit(fakeManager, { spec });
    expect(result.passed).toBe(true);
    expect(selected).toEqual([android.id, ios.id, android.id]);
    expect(activeDeviceId).toBe(android.id);
  });

  test('throws clearly when one platform is missing', async () => {
    const android = makeDevice('android', 'android:R3C');
    const fakeManager = {
      getState: () => ({ activeDeviceId: android.id, devices: [android] }) as unknown as AppState,
      selectDevice: async () => fakeManager.getState(),
      runAudit: async () => ({ report: makeReport(), loop: null, published: null }),
    };

    await expect(
      runParityAudit(fakeManager, {
        spec: { name: 'parity-check', appPackage: 'com.example.app', steps: [] },
      }),
    ).rejects.toThrow(/Missing online ios device/i);
  });

  test('stops if the iPhone disappears before selection', async () => {
    const android = makeDevice('android', 'android:one');
    const ios = makeDevice('ios', 'ios:two');
    let calls = 0;
    const getState = () => ({ activeDeviceId: android.id, devices: [android, ios] }) as unknown as AppState;
    const manager = { getState, selectDevice: async () => getState(), runAudit: async () => {
      calls++;
      return { report: makeReport(), loop: null, published: null };
    } };
    await expect(runParityAudit(manager, { spec: { name: 'test', appPackage: 'com.example', steps: [] } })).rejects.toThrow(/select/i);
    expect(calls).toBe(1);
  });
});
