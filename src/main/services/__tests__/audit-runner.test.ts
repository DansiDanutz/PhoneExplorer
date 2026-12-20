import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractXmlTexts,
  findXmlTextCenter,
  runAuditLoop,
  runAuditSpec,
  type AuditRuntime,
  type AuditSpec,
} from '../audit-runner';
import type { CdpDiagnostics, CdpDomMetrics, CdpSessionLike } from '../cdp-bridge';

function makeMockCdp(overrides: Partial<CdpDiagnostics> = {}, domOverride: Partial<CdpDomMetrics> = {}): CdpSessionLike & { closedCount: number } {
  let diag: CdpDiagnostics = {
    target: { id: 'p1', type: 'page', title: 'OpenPlayers', url: 'https://openplayers.live/' },
    socket: { name: 'chrome_devtools_remote', remote: 'localabstract:chrome_devtools_remote', kind: 'chrome' },
    localPort: 49200,
    consoleErrors: [],
    consoleWarnings: [],
    exceptions: [],
    failedRequests: [],
    canceledRequests: [],
    webSockets: [{ requestId: 'ws1', url: 'wss://openplayers.live/ws', status: 101, open: true, errors: [], createdAt: 1 }],
    requestCount: 12,
    ...overrides,
  };
  const dom: CdpDomMetrics = {
    url: 'https://openplayers.live/#/tournaments',
    title: 'OpenPlayers',
    readyState: 'complete',
    innerWidth: 412,
    innerHeight: 915,
    scrollWidth: 412,
    clientWidth: 412,
    horizontalOverflow: false,
    displayModeStandalone: true,
    bodyTextLength: 500,
    ...domOverride,
  };
  const session: CdpSessionLike & { closedCount: number } = {
    target: diag.target,
    socket: diag.socket,
    localPort: diag.localPort,
    closedCount: 0,
    async send<T = unknown>() {
      return {} as T;
    },
    async evaluate<T = unknown>(expr: string) {
      if (expr.includes('location.hash')) return '#/tournaments' as T;
      if (expr.includes('el.click()')) return { clicked: true, label: 'Watch' } as T;
      return { ok: true, count: 16 } as T;
    },
    async navigate() {},
    async domMetrics() {
      return dom;
    },
    snapshotDiagnostics() {
      return diag;
    },
    clearDiagnostics() {
      diag = { ...diag, consoleErrors: [], exceptions: [], failedRequests: [] };
    },
    async close() {
      session.closedCount += 1;
    },
  };
  return session;
}

describe('audit-runner XML & scorecard engine', () => {
  it('parses UIAutomator XML bounds and decodes entities', () => {
    const xml = '<hierarchy><node text="Flip &amp; Go" content-desc="" bounds="[40,300][440,420]" /><node text="" content-desc="Watch Live" bounds="[10,10][110,50]" /></hierarchy>';
    expect(findXmlTextCenter(xml, 'Flip & Go')).toEqual({ x: 240, y: 360, matched: 'Flip & Go' });
    expect(extractXmlTexts(xml)).toEqual(['Flip & Go', 'Watch Live']);
  });

  it('scores a clean multi-step audit as 10/10 PASSED and persists report.json + PNG captures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-audit-pass-'));
    try {
      const cdp = makeMockCdp({
        failedRequests: [{ requestId: 'r9', url: 'https://openplayers.live/favicon.ico', status: 404, timestamp: 1 }],
      });
      const tapped: Array<[number, number]> = [];
      const spec: AuditSpec = {
        name: 'Clean Test Audit',
        appPackage: 'org.example.app',
        cdpUrlFilter: 'openplayers.live',
        ignoreRequestUrlPatterns: ['favicon\\.ico$'],
        backendCommand: ['fake-audit', '--json'],
        steps: [
          { name: 'Launch', action: 'launch', ms: 10 },
          { name: 'Go Tournaments', action: 'open_url', url: '#/tournaments', ms: 10, capture: 'tourneys' },
          { name: 'Assert cycle', action: 'assert_cdp', expression: '(() => ({ ok: true }))()' },
          { name: 'Tap button', action: 'tap_text', text: 'Flip & Go', ms: 10 },
        ],
      };

      const runtime: AuditRuntime = {
        serial: 'R3CX20LQRAX',
        outputDir: dir,
        async launch() {},
        async openUrl() {},
        async tap(x, y) {
          tapped.push([x, y]);
        },
        async swipe() {},
        async screenshot() {
          return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        },
        async dumpXml() {
          return '<hierarchy><node text="Flip &amp; Go" bounds="[100,200][300,280]" /></hierarchy>';
        },
        async attachCdp() {
          return cdp;
        },
        async runBackendCommand() {
          return { exitCode: 0, stdout: JSON.stringify({ ok: true, anomalies: [] }), stderr: '' };
        },
      };

      const report = await runAuditSpec(spec, runtime);
      expect(tapped).toEqual([[200, 240]]);
      expect(cdp.closedCount).toBe(1);
      expect(report.scorecard.passed).toBe(true);
      expect(report.scorecard.overall).toBe(10);
      expect(report.scorecard.counts.ignoredFailedRequests).toBe(1);

      const saved = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
      expect(saved.scorecard.overall).toBe(10);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('penalizes console errors, HTTP failures, horizontal overflow, and backend error anomalies', async () => {
    const cdp = makeMockCdp(
      {
        consoleErrors: [{ level: 'error', text: 'Uncaught rejection', timestamp: 1 }],
        failedRequests: [{ requestId: 'r1', url: 'https://openplayers.live/api/tournaments', status: 502, timestamp: 1 }],
      },
      { horizontalOverflow: true, scrollWidth: 460, clientWidth: 390 },
    );
    const spec: AuditSpec = {
      name: 'Failing Health Audit',
      appPackage: 'org.example.app',
      cdpUrlFilter: 'openplayers.live',
      backendCommand: ['fake-audit'],
      steps: [
        { name: 'Launch', action: 'launch', ms: 5 },
        { name: 'Open', action: 'open_url', url: '#/home', ms: 5 },
      ],
    };

    const report = await runAuditSpec(spec, {
      serial: 'DEV2',
      async launch() {},
      async openUrl() {},
      async tap() {},
      async swipe() {},
      async screenshot() {
        return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      },
      async attachCdp() {
        return cdp;
      },
      async runBackendCommand() {
        return {
          exitCode: 1,
          stdout: JSON.stringify({
            ok: false,
            anomalies: [{ code: 'zombie_rotation_covers', severity: 'error', detail: '10 covers' }],
          }),
          stderr: '',
        };
      },
    });

    expect(report.scorecard.passed).toBe(false);
    expect(report.scorecard.cdpHealth).toBe(5.5); // 10 - 2.5 - 2.0
    expect(report.scorecard.layoutIntegrity).toBe(5); // 2 steps with horizontalOverflow -> 10 - 5
    expect(report.scorecard.backendIntegrity).toBe(7); // 10 - 3
    expect(report.scorecard.overall).toBeLessThan(8);
  });

  it('runAuditLoop continues while anomaly count drains and stops when reaching targetScore', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-loop-target-'));
    try {
      const remaining = [7, 4, 0];
      let calls = 0;
      const spec: AuditSpec = {
        name: 'Loop Target Test',
        appPackage: 'org.example.app',
        backendCommand: ['fake-backend'],
        steps: [{ name: 'Launch', action: 'launch', ms: 1, capture: 'home' }],
      };
      const res = await runAuditLoop(
        spec,
        {
          serial: 'DEV1',
          outputDir: dir,
          async launch() {},
          async openUrl() {},
          async tap() {},
          async swipe() {},
          async screenshot() {
            return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
          },
          async runBackendCommand() {
            const left = remaining[Math.min(calls++, remaining.length - 1)];
            return {
              exitCode: left > 0 ? 1 : 0,
              stdout: JSON.stringify({
                ok: left === 0,
                anomalies:
                  left > 0
                    ? [{ code: 'zombie_rotation_covers', severity: 'error', detail: `${left} covers running.` }]
                    : [],
              }),
              stderr: '',
            };
          },
        },
        { targetScore: 10, maxRuns: 5, delayMs: 0, plateauRuns: 2 },
      );

      expect(res.loop.attempts).toBe(3);
      expect(res.loop.stopReason).toBe('target_reached');
      expect(res.loop.bestRun).toBe(3);
      expect(res.bestReport.scorecard.overall).toBe(10);
      expect(res.bestReport.scorecard.passed).toBe(true);
      expect(res.loop.runs.map((r) => r.anomalyMetricSum)).toEqual([7, 4, 0]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runAuditLoop stops on plateau and keeps highest-scoring run', async () => {
    const scores = [
      { left: 7, consoleErrors: 0 },
      { left: 7, consoleErrors: 1 }, // worse
      { left: 7, consoleErrors: 0 }, // tied, no improvement over #1 -> 2nd non-improving run => plateau
    ];
    let idx = 0;
    const res = await runAuditLoop(
      {
        name: 'Plateau Test',
        appPackage: 'org.example.app',
        cdpUrlFilter: 'openplayers.live',
        backendCommand: ['fake-backend'],
        steps: [{ name: 'Launch', action: 'launch', ms: 1 }],
      },
      {
        serial: 'DEV1',
        async launch() {},
        async openUrl() {},
        async tap() {},
        async swipe() {},
        async screenshot() {
          return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        },
        async attachCdp() {
          const item = scores[idx - 1] ?? scores[0];
          return makeMockCdp(
            item.consoleErrors
              ? { consoleErrors: [{ level: 'error', text: 'err', timestamp: 1 }] }
              : {},
          );
        },
        async runBackendCommand() {
          const cur = scores[Math.min(idx++, scores.length - 1)];
          return {
            exitCode: 1,
            stdout: JSON.stringify({
              ok: false,
              anomalies: [{ code: 'zombie_rotation_covers', severity: 'error', detail: `${cur.left} covers` }],
            }),
            stderr: '',
          };
        },
      },
      { targetScore: 10, maxRuns: 6, delayMs: 0, plateauRuns: 2 },
    );

    expect(res.loop.attempts).toBe(3);
    expect(res.loop.stopReason).toBe('plateau');
    expect(res.bestReport.scorecard.overall).toBe(res.loop.bestScore);
    expect(res.bestReport.scorecard.counts.consoleErrors).toBe(0);
  });

  it('waives backend failure only when anomalies explain the failure under allowBackendAnomalies', async () => {
    const baseRuntime = (stdout: string): AuditRuntime => ({
      serial: 'DEV-BACKEND',
      async launch() {},
      async openUrl() {},
      async tap() {},
      async swipe() {},
      async screenshot() {
        return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      },
      async runBackendCommand() {
        return { exitCode: 1, stdout, stderr: '' };
      },
    });
    const spec: AuditSpec = {
      name: 'Allowlist Verification',
      appPackage: 'org.example.app',
      allowBackendAnomalies: ['known_drain'],
      backendCommand: ['fake-audit'],
      steps: [{ name: 'Launch', action: 'launch', ms: 1 }],
    };

    const unexplained = await runAuditSpec(
      spec,
      baseRuntime(JSON.stringify({ ok: false, anomalies: [] })),
    );
    expect(unexplained.scorecard.backendIntegrity).toBe(7);
    expect(unexplained.scorecard.counts.backendUnexpectedErrors).toBe(1);
    expect(unexplained.scorecard.passed).toBe(false);

    const explained = await runAuditSpec(
      spec,
      baseRuntime(
        JSON.stringify({
          ok: false,
          anomalies: [{ code: 'known_drain', severity: 'error', detail: 'draining' }],
        }),
      ),
    );
    expect(explained.scorecard.backendIntegrity).toBe(10);
    expect(explained.scorecard.counts.backendUnexpectedErrors).toBe(0);
    expect(explained.scorecard.passed).toBe(true);
  });

  it('preserves native runtime.openUrl for deep links and before a CDP socket exists', async () => {
    const openedUrls: string[] = [];
    const deepLinkReport = await runAuditSpec(
      {
        name: 'Native Deep Link Audit',
        appPackage: 'org.example.native',
        steps: [
          { name: 'Launch', action: 'launch', ms: 1 },
          { name: 'Open Settings Deep Link', action: 'open_url', url: 'myapp://settings', ms: 1 },
        ],
      },
      {
        serial: 'DEV-NATIVE',
        async launch() {},
        async openUrl(url) {
          openedUrls.push(url);
        },
        async tap() {},
        async swipe() {},
        async screenshot() {
          return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        },
        async attachCdp() {
          throw new Error('Should not attach CDP for native deep link');
        },
      },
    );
    expect(openedUrls).toEqual(['myapp://settings']);
    expect(deepLinkReport.scorecard.passed).toBe(true);
    expect(deepLinkReport.scorecard.overall).toBe(10);

    const fallbackOpened: string[] = [];
    const cdp = makeMockCdp();
    let attachCalls = 0;
    const coldStartReport = await runAuditSpec(
      {
        name: 'Cold Browser Attach Audit',
        appPackage: 'com.android.chrome',
        cdpUrlFilter: 'openplayers.live',
        steps: [
          { name: 'Open First Page', action: 'open_url', url: 'https://openplayers.live/', ms: 1 },
          { name: 'Verify DOM', action: 'assert_cdp', expression: '(() => ({ ok: true }))()' },
        ],
      },
      {
        serial: 'DEV-CHROME',
        async launch() {},
        async openUrl(url) {
          fallbackOpened.push(url);
        },
        async tap() {},
        async swipe() {},
        async screenshot() {
          return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        },
        async attachCdp() {
          attachCalls += 1;
          if (attachCalls === 1) {
            throw new Error('No DevTools socket open yet');
          }
          return cdp;
        },
      },
    );
    expect(fallbackOpened).toEqual(['https://openplayers.live/']);
    expect(attachCalls).toBe(2);
    expect(coldStartReport.scorecard.cdpHealth).toBe(10);
    expect(coldStartReport.scorecard.passed).toBe(true);
    expect(coldStartReport.scorecard.overall).toBe(10);
  });

  it('supports iOS OCR-only text waits, taps, and assertions while failing unreadable notContains checks', async () => {
    const tapped: Array<[number, number]> = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const iosReport = await runAuditSpec(
      {
        name: 'iOS OCR Flow',
        appPackage: 'com.example.ios',
        steps: [
          { action: 'wait', text: 'Continue', timeoutMs: 300 },
          { action: 'tap_text', text: 'Continue', timeoutMs: 300, ms: 1 },
          { action: 'assert_ui', contains: ['Continue'], notContains: ['Fatal Error'] },
        ],
      },
      {
        serial: 'IOS-1',
        async launch() {},
        async openUrl() {},
        async tap(x, y) {
          tapped.push([x, y]);
        },
        async swipe() {},
        async screenshot() {
          return png;
        },
        async attachCdp() { throw new Error('No DevTools socket'); },
        async ocrScreen() {
          return [{ text: 'Continue', x: 196, y: 740 }];
        },
      },
    );

    expect(iosReport.scorecard.passed).toBe(true);
    expect(iosReport.scorecard.overall).toBe(10);
    expect(tapped).toEqual([[196, 740]]);

    const emptyReport = await runAuditSpec(
      {
        name: 'Unreadable Assert',
        appPackage: 'com.example.ios',
        steps: [{ action: 'assert_ui', notContains: ['Fatal Error'] }],
      },
      {
        serial: 'IOS-2',
        async launch() {},
        async openUrl() {},
        async tap() {},
        async swipe() {},
        async screenshot() {
          return png;
        },
        async ocrScreen() {
          return [];
        },
      },
    );

    expect(emptyReport.scorecard.passed).toBe(false);
    expect(emptyReport.steps[0]?.ok).toBe(false);
    expect(emptyReport.steps[0]?.error).toMatch(/no readable text/i);
  });

  it('rejects unsafe URL schemes and invalid package names in audit specs', async () => {
    const runtime: AuditRuntime = {
      serial: 'DEV-SEC',
      async launch() {},
      async openUrl() {},
      async tap() {},
      async swipe() {},
      async screenshot() {
        return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      },
    };
    const badPkg = await runAuditSpec(
      {
        name: 'Bad Package',
        appPackage: 'com.example;rm -rf /',
        steps: [{ name: 'Launch', action: 'launch', ms: 1 }],
      },
      runtime,
    );
    expect(badPkg.steps[0]?.ok).toBe(false);
    expect(badPkg.steps[0]?.error).toMatch(/Invalid Android package name/);

    const badUrl = await runAuditSpec(
      {
        name: 'Bad Scheme',
        appPackage: 'org.example.app',
        steps: [{ name: 'Open Intent', action: 'open_url', url: 'intent://evil#Intent;end', ms: 1 }],
      },
      runtime,
    );
    expect(badUrl.steps[0]?.ok).toBe(false);
    expect(badUrl.steps[0]?.error).toMatch(/not allowed/i);
  });
});
