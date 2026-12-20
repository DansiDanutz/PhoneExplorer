#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { connectAndroidCdp, createExecAdbCdpTransport } from '../src/main/services/cdp-bridge.ts';
import {
  execBackendCommand,
  runAuditLoop,
  runAuditSpec,
} from '../src/main/services/audit-runner.ts';
import {
  listPublishedAudits,
  loadLatestPublishedAudit,
  publishAuditToLibrary,
} from '../src/main/services/audit-library.ts';

// Same single-quote escaping as adb.ts, kept local so the CLI stays Node type-strip friendly.
function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function resolveAdb() {
  const candidates = [
    process.env.ADB_PATH,
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
    join(homedir(), 'Android/Sdk/platform-tools/adb'),
    '/usr/bin/adb',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? 'adb';
}

function runCmd(bin, args, timeout = 15_000, buffer = false) {
  return new Promise((resolvePromise, reject) => {
    execFile(
      bin,
      args,
      { timeout, maxBuffer: 48 * 1024 * 1024, encoding: buffer ? 'buffer' : 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(String(stderr || err.message)));
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

function parseNumberFlag(raw, name) {
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} requires a numeric value.`);
  return n;
}

function parseArgs(argv) {
  const out = {
    mode: 'run',
    specPath: null,
    latestFilter: undefined,
    listLimit: 10,
    serial: null,
    outDir: null,
    skipBackend: false,
    json: false,
    saveToLibrary: true,
    deviceName: null,
    loop: false,
    targetScore: 10,
    maxRuns: 5,
    delayMs: 15_000,
    plateauRuns: 2,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--serial') {
      out.serial = argv[++i] ?? null;
    } else if (a === '--out') {
      out.outDir = argv[++i] ?? null;
    } else if (a === '--skip-backend') {
      out.skipBackend = true;
    } else if (a === '--json') {
      out.json = true;
    } else if (a === '--no-library') {
      out.saveToLibrary = false;
    } else if (a === '--device-name') {
      out.deviceName = argv[++i] ?? null;
    } else if (a === '--loop') {
      out.loop = true;
    } else if (a === '--target-score') {
      out.targetScore = parseNumberFlag(argv[++i], '--target-score');
    } else if (a === '--max-runs') {
      out.maxRuns = parseNumberFlag(argv[++i], '--max-runs');
      if (out.maxRuns > 1) out.loop = true;
    } else if (a === '--delay-ms') {
      out.delayMs = parseNumberFlag(argv[++i], '--delay-ms');
    } else if (a === '--plateau-runs') {
      out.plateauRuns = parseNumberFlag(argv[++i], '--plateau-runs');
    } else if (a === '--latest') {
      out.mode = 'latest';
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        out.latestFilter = argv[++i];
      }
    } else if (a === '--list') {
      out.mode = 'list';
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        out.listLimit = parseNumberFlag(argv[++i], '--list');
      }
    } else if (!a.startsWith('--') && !out.specPath) {
      out.specPath = a;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (out.mode === 'run' && !out.specPath) {
    throw new Error(
      'Usage:\n' +
        '  node scripts/phone-audit.mjs <spec.json> [--serial <serial>] [--out <dir>] [--loop] [--target-score 10] [--max-runs 5] [--delay-ms 15000] [--plateau-runs 2] [--skip-backend] [--no-library] [--json]\n' +
        '  node scripts/phone-audit.mjs --latest [specName] [--json]\n' +
        '  node scripts/phone-audit.mjs --list [limit] [--json]',
    );
  }
  return out;
}

async function pickSerial(adb, requested) {
  if (requested) return requested;
  const raw = await runCmd(adb, ['devices', '-l']);
  for (const line of String(raw).split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] && parts[1] === 'device') return parts[0];
  }
  throw new Error('No online Android device found via `adb devices -l`.');
}

async function detectDeviceName(adb, serial, explicit) {
  if (explicit) return explicit;
  const market = String(
    await runCmd(adb, ['-s', serial, 'shell', 'getprop', 'ro.product.marketname']).catch(() => ''),
  ).trim();
  if (market) return market;
  const model = String(
    await runCmd(adb, ['-s', serial, 'shell', 'getprop', 'ro.product.model']).catch(() => ''),
  ).trim();
  return model || serial;
}

async function ensureUnlocked(adb, serial) {
  await runCmd(adb, ['-s', serial, 'shell', 'input', 'keyevent', '224']).catch(() => undefined);
  const win = String(await runCmd(adb, ['-s', serial, 'shell', 'dumpsys', 'window']).catch(() => ''));
  if (/mDreamingLockscreen=true|isStatusBarKeyguard=true/i.test(win)) {
    throw new Error(
      `Android device ${serial} appears locked (PIN/keyguard active). Unlock the phone screen and re-run the audit.`,
    );
  }
}

function printHandoff(h, label = 'Stored Audit Artefact') {
  console.log(`\n=== ${label} ===`);
  console.log(`  ID:           ${h.id}`);
  console.log(`  Spec:         ${h.specName} (${h.deviceName} · ${h.serial})`);
  console.log(`  Scorecard:    Overall=${h.scorecard.overall}/10 (${h.scorecard.passed ? 'PASSED' : 'FAILED'}) | UI=${h.scorecard.uiFlow} | CDP=${h.scorecard.cdpHealth ?? 'n/a'} | Layout=${h.scorecard.layoutIntegrity ?? 'n/a'} | Backend=${h.scorecard.backendIntegrity ?? 'n/a'}`);
  if (h.loop) {
    console.log(`  Loop:         attempts=${h.loop.attempts}/${h.loop.maxRuns}, best=#${h.loop.bestRun} (${h.loop.bestScore}/10), stop=${h.loop.stopReason}`);
  }
  console.log(`  Artefact HTML: ${h.artefactHtmlPath}`);
  console.log(`  Day Tab Copy:  ${join(h.dayArtefactDir, 'artefact.html')}`);
  console.log(`  Handoff JSON:  ${h.handoffJsonPath}`);
  console.log(`  Screenshots (${h.screenshots.length}):`);
  for (const s of h.screenshots) {
    console.log(`    - ${s.id} (${s.width}x${s.height}): ${s.libraryPath}`);
  }
  console.log(`  Findings (${h.findings.length}):`);
  if (h.findings.length === 0) {
    console.log('    - None (clean)');
  } else {
    for (const f of h.findings) {
      console.log(`    - [${f.severity}] (${f.area}:${f.code}) ${f.detail}`);
    }
  }
  console.log(`\nNext-Task Handoff Prompt:\n  ${h.nextTaskPrompt}\n`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.mode === 'latest') {
    const handoff = await loadLatestPublishedAudit({ specName: opts.latestFilter });
    if (opts.json) {
      console.log(JSON.stringify(handoff, null, 2));
    } else if (!handoff) {
      console.log('No audit artefacts found in PhoneExplorer Library.');
    } else {
      printHandoff(handoff, 'Latest Stored Audit Artefact');
    }
    process.exitCode = handoff ? 0 : 1;
    return;
  }

  if (opts.mode === 'list') {
    const audits = await listPublishedAudits({ limit: opts.listLimit });
    if (opts.json) {
      console.log(JSON.stringify({ audits }, null, 2));
    } else if (audits.length === 0) {
      console.log('No audit artefacts found in PhoneExplorer Library.');
    } else {
      console.log(`\nStored Audit Artefacts (${audits.length}):`);
      for (const a of audits) {
        console.log(
          `  - ${a.id} | ${a.specName} | ${a.scorecard.overall}/10 (${a.scorecard.passed ? 'PASSED' : 'FAILED'}) | findings=${a.findings.length} | ${a.artefactHtmlPath}`,
        );
      }
      console.log('');
    }
    return;
  }

  const specRaw = await fs.readFile(resolve(opts.specPath), 'utf8');
  const spec = JSON.parse(specRaw);

  const adb = resolveAdb();
  const serial = await pickSerial(adb, opts.serial);
  await ensureUnlocked(adb, serial);
  const deviceName = await detectDeviceName(adb, serial, opts.deviceName);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outputDir = resolve(
    opts.outDir || join('.shots', 'audits', `${stamp}-${spec.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`),
  );
  const transport = createExecAdbCdpTransport(adb);

  const sizeOut = String(await runCmd(adb, ['-s', serial, 'shell', 'wm', 'size']).catch(() => ''));
  const sizeMatch = /(?:Override|Physical) size:\s*(\d+)x(\d+)/i.exec(sizeOut);
  const size = sizeMatch ? { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) } : { width: 1080, height: 2340 };

  const runtime = {
    serial,
    outputDir,
    skipBackend: opts.skipBackend,
    async launch(pkg) {
      const out = String(
        await runCmd(adb, ['-s', serial, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']).catch(
          (e) => e.message,
        ),
      );
      if (/No activities found|monkey aborted|crash/i.test(out)) {
        const resolved = String(
          await runCmd(adb, ['-s', serial, 'shell', 'cmd', 'package', 'resolve-activity', '--brief', pkg]),
        );
        const component = resolved
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => /^[\w.]+\/[\w.$]+$/.test(l))
          .pop();
        if (!component) throw new Error(`No launchable activity found for ${pkg}`);
        await runCmd(adb, ['-s', serial, 'shell', 'am', 'start', '-n', component]);
      }
    },
    async openUrl(url) {
      await runCmd(adb, ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellQuote(url)]);
    },
    async tap(x, y) {
      await runCmd(adb, ['-s', serial, 'shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))]);
    },
    async swipe(dir) {
      const cx = Math.round(size.width / 2);
      const cy = Math.round(size.height / 2);
      const dx = Math.round(size.width * 0.35);
      const dy = Math.round(size.height * 0.28);
      const coords =
        dir === 'up'
          ? [cx, cy + dy, cx, cy - dy]
          : dir === 'down'
            ? [cx, cy - dy, cx, cy + dy]
            : dir === 'left'
              ? [cx + dx, cy, cx - dx, cy]
              : [cx - dx, cy, cx + dx, cy];
      await runCmd(adb, ['-s', serial, 'shell', 'input', 'swipe', ...coords.map(String), '280']);
    },
    async screenshot() {
      const buf = await runCmd(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], 15_000, true);
      if (!Buffer.isBuffer(buf) || buf.length < 100) {
        throw new Error('Empty screenshot returned by device');
      }
      return buf;
    },
    async dumpXml() {
      const remote = `/sdcard/pe_audit_dump-${Date.now()}.xml`;
      await runCmd(adb, ['-s', serial, 'shell', 'uiautomator', 'dump', remote], 15_000);
      try {
        return String(await runCmd(adb, ['-s', serial, 'exec-out', 'cat', remote], 10_000));
      } finally {
        void runCmd(adb, ['-s', serial, 'shell', 'rm', '-f', remote]).catch(() => undefined);
      }
    },
    attachCdp(urlFilter, socket) {
      return connectAndroidCdp({ serial, transport, urlFilter, socket });
    },
    runBackendCommand(cmd) {
      return execBackendCommand(cmd);
    },
  };

  let report;
  let loopSummary = null;
  if (opts.loop) {
    const looped = await runAuditLoop(spec, runtime, {
      targetScore: opts.targetScore,
      maxRuns: opts.maxRuns,
      delayMs: opts.delayMs,
      plateauRuns: opts.plateauRuns,
      onRunComplete(entry, _r, isBest) {
        if (!opts.json) {
          console.log(
            `[Loop Run #${entry.run}] score=${entry.overall}/10 (${entry.passed ? 'PASSED' : 'FAILED'}) | anomalies=${entry.anomalyMetricSum} | improved=${entry.improved} | best=${isBest ? 'YES' : 'no'} (${entry.durationMs}ms)`,
          );
        }
      },
    });
    report = looped.bestReport;
    loopSummary = looped.loop;
  } else {
    report = await runAuditSpec(spec, runtime);
  }

  let published = null;
  if (opts.saveToLibrary) {
    published = await publishAuditToLibrary(report, { deviceName });
  }

  if (opts.json) {
    console.log(JSON.stringify({ report, loop: loopSummary, handoff: published?.handoff ?? null }, null, 2));
  } else {
    console.log(`\n[PhoneExplorer Audit] ${report.specName} (${deviceName} · ${report.serial}) · ${report.durationMs}ms`);
    console.log(`Output: ${report.outputDir}`);
    if (loopSummary) {
      console.log(
        `\nLoop Summary: attempts=${loopSummary.attempts}/${loopSummary.maxRuns} · bestRun=#${loopSummary.bestRun} (${loopSummary.bestScore}/10) · stopReason=${loopSummary.stopReason}`,
      );
      for (const r of loopSummary.runs) {
        console.log(
          `  - Run #${r.run}: ${r.overall}/10 (${r.passed ? 'PASS' : 'FAIL'}) | anomalyMetricSum=${r.anomalyMetricSum}${r.run === loopSummary.bestRun ? '  <-- BEST' : ''}`,
        );
      }
    }
    console.log('\nSteps:');
    for (const s of report.steps) {
      const mark = s.ok ? 'PASS' : s.optional ? 'WARN' : 'FAIL';
      const extra = s.ok ? s.detail || '' : s.error || '';
      console.log(`  [${mark}] ${s.index + 1}. ${s.name} (${s.durationMs}ms)${extra ? ' — ' + extra : ''}`);
      if (s.dom) {
        console.log(
          `         dom: ${s.dom.innerWidth}x${s.dom.innerHeight}, scrollW=${s.dom.scrollWidth}, clientW=${s.dom.clientWidth}, overflow=${s.dom.horizontalOverflow}, standalone=${s.dom.displayModeStandalone}`,
        );
      }
      if (s.screenshotPath) {
        console.log(`         shot: ${s.screenshotPath}`);
      }
    }
    if (report.cdp) {
      const s = report.scorecard.counts;
      console.log('\nCDP Diagnostics:');
      console.log(`  Target: ${report.cdp.target.url} (via @${report.cdp.socket.name})`);
      console.log(
        `  Requests=${report.cdp.requestCount} | Failed=${s.failedRequests} (ignored=${s.ignoredFailedRequests}) | ConsoleErrors=${s.consoleErrors} | Exceptions=${s.exceptions} | WS=${s.webSockets} (wsErrors=${s.webSocketErrors})`,
      );
    }
    if (report.backend) {
      console.log('\nBackend Audit:');
      console.log(`  Exit=${report.backend.exitCode} | ok=${report.backend.ok} | parsed=${report.backend.parsedOk}`);
      for (const a of report.backend.anomalies) {
        console.log(`    - [${a.severity}] ${a.code}: ${a.detail}`);
      }
    }
    const sc = report.scorecard;
    console.log('\nScorecard:');
    console.log(
      `  Overall=${sc.overall}/10 (${sc.passed ? 'PASSED' : 'FAILED'}) | UI=${sc.uiFlow} | CDP=${sc.cdpHealth ?? 'n/a'} | Layout=${sc.layoutIntegrity ?? 'n/a'} | Backend=${sc.backendIntegrity ?? 'n/a'}`,
    );
    if (published) {
      if (published.archivedPreviousDayDir) {
        console.log(`\nArchived previous same-day artefact -> ${published.archivedPreviousDayDir}`);
      }
      printHandoff(published.handoff, 'Saved to PhoneExplorer Library & Artefacts');
    }
  }

  process.exitCode = report.scorecard.passed ? 0 : 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
