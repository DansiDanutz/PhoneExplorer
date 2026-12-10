import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  listPublishedAudits,
  loadLatestPublishedAudit,
  pngDimensions,
  publishAuditToLibrary,
} from '../audit-library';
import type { AuditReport } from '../audit-runner';

function fakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe('audit-library persistence & next-task handoff', () => {
  it('parses PNG IHDR dimensions', () => {
    expect(pngDimensions(fakePng(1080, 2340))).toEqual({ width: 1080, height: 2340 });
    expect(pngDimensions(Buffer.from('not-png'))).toEqual({ width: 1080, height: 2400 });
  });

  it('publishes audit screenshots + artefact to Library, preserves prior items & same-day artefacts, and loads latest handoff', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pe-lib-test-'));
    const libraryRoot = join(root, 'library');
    const artefactRoot = join(libraryRoot, 'Artefacts');
    const sourceDir = join(root, 'run-out');
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(libraryRoot, { recursive: true });

    try {
      const pngPath = join(sourceDir, 'home.png');
      writeFileSync(pngPath, fakePng(1440, 3120));

      // Seed an existing Library screenshot and an existing same-day non-audit artefact.
      writeFileSync(
        join(libraryRoot, 'index.json'),
        JSON.stringify({
          version: 1,
          items: [
            {
              id: '2026-12-10/existing.png',
              createdAt: 1000,
              width: 1080,
              height: 2340,
              deviceName: 'Galaxy S24+',
              platform: 'android',
              caption: 'Existing capture',
              group: 'manual',
            },
          ],
        }),
      );

      const now = new Date();
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const dayDir = join(artefactRoot, day);
      mkdirSync(dayDir, { recursive: true });
      writeFileSync(
        join(dayDir, 'artefact.json'),
        JSON.stringify({
          version: 1,
          title: 'Earlier Same-Day Walkthrough',
          subtitle: 'Keep me safe',
          deviceName: 'MCP',
          sections: [{ id: 's1', title: 'S1', description: 'D1', image: 'data:image/png;base64,AAAA' }],
          createdAt: 2000,
          folder: dayDir,
        }),
      );
      writeFileSync(join(dayDir, 'artefact.html'), '<html><body>old</body></html>');

      const report: AuditReport = {
        specName: 'OpenPlayers Mobile + Live Cycle Audit',
        serial: 'R3CX20LQRAX',
        startedAt: now.toISOString(),
        finishedAt: now.toISOString(),
        durationMs: 12_345,
        outputDir: sourceDir,
        steps: [
          {
            index: 0,
            name: 'Home',
            action: 'open_url',
            ok: true,
            optional: false,
            durationMs: 400,
            detail: 'Opened #/',
            screenshotPath: pngPath,
            dom: {
              url: 'https://openplayers.live/#/',
              title: 'OpenPlayers',
              readyState: 'complete',
              innerWidth: 384,
              innerHeight: 750,
              scrollWidth: 384,
              clientWidth: 384,
              horizontalOverflow: false,
              displayModeStandalone: true,
              bodyTextLength: 320,
            },
          },
        ],
        cdp: null,
        backend: {
          command: ['ssh', 'dexter', 'audit'],
          exitCode: 1,
          ok: false,
          parsedOk: true,
          anomalies: [{ code: 'zombie_rotation_covers', severity: 'error', detail: '7 covers' }],
        },
        scorecard: {
          overall: 8.8,
          passed: false,
          uiFlow: 10,
          cdpHealth: null,
          layoutIntegrity: 10,
          backendIntegrity: 7,
          counts: {
            requiredTotal: 1,
            requiredPassed: 1,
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
            backendUnexpectedErrors: 1,
          },
        },
      };

      const pub = await publishAuditToLibrary(report, {
        libraryRoot,
        artefactRoot,
        deviceName: 'Galaxy S24+',
      });

      expect(pub.archivedPreviousDayDir).not.toBeNull();
      expect(existsSync(join(pub.archivedPreviousDayDir!, 'artefact.json'))).toBe(true);
      expect(existsSync(join(pub.archivedPreviousDayDir!, 'artefact.html'))).toBe(true);

      const libIndex = JSON.parse(readFileSync(join(libraryRoot, 'index.json'), 'utf8'));
      expect(libIndex.items).toHaveLength(2);
      expect(libIndex.items[0].id).toBe(pub.handoff.screenshots[0].id);
      expect(libIndex.items[1].id).toBe('2026-12-10/existing.png');
      expect(existsSync(pub.handoff.screenshots[0].libraryPath)).toBe(true);

      const artefactDoc = JSON.parse(readFileSync(join(dayDir, 'artefact.json'), 'utf8'));
      expect(artefactDoc.title).toContain('OpenPlayers Mobile + Live Cycle Audit');
      expect(artefactDoc.sections).toHaveLength(1);
      expect(existsSync(pub.handoff.artefactHtmlPath)).toBe(true);
      expect(existsSync(pub.handoff.reportJsonPath)).toBe(true);

      const latest = await loadLatestPublishedAudit({ artefactRoot, specName: 'OpenPlayers' });
      expect(latest?.id).toBe(pub.handoff.id);
      expect(latest?.nextTaskPrompt).toContain('zombie_rotation_covers');
      expect((await listPublishedAudits({ artefactRoot }))).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('archives a manual same-day artefact even if an earlier audit left handoff.json behind', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pe-lib-manual-'));
    const libraryRoot = join(root, 'library');
    const artefactRoot = join(libraryRoot, 'Artefacts');
    const sourceDir = join(root, 'run-out');
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(libraryRoot, { recursive: true });

    try {
      const pngPath = join(sourceDir, 'home.png');
      writeFileSync(pngPath, fakePng(1440, 3120));
      const now = new Date();
      const makeReport = (specName: string): AuditReport => ({
        specName,
        serial: 'R3CX20LQRAX',
        startedAt: now.toISOString(),
        finishedAt: now.toISOString(),
        durationMs: 500,
        outputDir: sourceDir,
        steps: [
          {
            index: 0,
            name: 'Home',
            action: 'open_url',
            ok: true,
            optional: false,
            durationMs: 100,
            screenshotPath: pngPath,
          },
        ],
        cdp: null,
        backend: null,
        scorecard: {
          overall: 10,
          passed: true,
          uiFlow: 10,
          cdpHealth: null,
          layoutIntegrity: null,
          backendIntegrity: null,
          counts: {
            requiredTotal: 1,
            requiredPassed: 1,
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
      });

      const first = await publishAuditToLibrary(makeReport('First Audit'), {
        libraryRoot,
        artefactRoot,
      });
      const dayDir = first.handoff.dayArtefactDir;

      // Simulate DeviceManager.saveArtefact replacing dayDir/artefact.json & artefact.html only.
      writeFileSync(
        join(dayDir, 'artefact.json'),
        JSON.stringify({
          version: 1,
          title: 'Manual Screen Walkthrough',
          subtitle: 'Custom annotation',
          deviceName: 'Galaxy S24+',
          sections: [{ id: 's1', title: 'Manual', description: 'Keep me', image: 'data:image/png;base64,BBBB' }],
          createdAt: 999999,
          folder: dayDir,
        }),
      );
      writeFileSync(join(dayDir, 'artefact.html'), '<html><body>manual walkthrough</body></html>');

      const second = await publishAuditToLibrary(makeReport('Second Audit'), {
        libraryRoot,
        artefactRoot,
      });

      expect(second.archivedPreviousDayDir).not.toBeNull();
      const archivedArtefact = JSON.parse(
        readFileSync(join(second.archivedPreviousDayDir!, 'artefact.json'), 'utf8'),
      );
      expect(archivedArtefact.title).toBe('Manual Screen Walkthrough');
      expect(existsSync(join(second.archivedPreviousDayDir!, 'handoff.json'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
