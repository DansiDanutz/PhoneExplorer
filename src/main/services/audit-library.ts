import { promises as fs, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AuditLoopSummary, AuditReport } from './audit-runner';

export interface AuditFinding {
  area: 'ui' | 'cdp' | 'layout' | 'backend';
  severity: 'error' | 'warn';
  code: string;
  detail: string;
}

export interface PublishedScreenshotRef {
  step: string;
  id: string;
  libraryPath: string;
  caption: string;
  width: number;
  height: number;
}

export interface AuditHandoff {
  version: 1;
  id: string;
  specName: string;
  serial: string;
  deviceName: string;
  createdAt: number;
  isoTime: string;
  scorecard: AuditReport['scorecard'];
  loop: AuditLoopSummary | null;
  findings: AuditFinding[];
  screenshots: PublishedScreenshotRef[];
  artefactDir: string;
  dayArtefactDir: string;
  artefactHtmlPath: string;
  artefactJsonPath: string;
  reportJsonPath: string;
  handoffJsonPath: string;
  nextTaskPrompt: string;
}

export interface PublishAuditOptions {
  libraryRoot?: string;
  artefactRoot?: string;
  deviceName?: string;
  group?: string;
}

export interface PublishedAuditArtefact {
  handoff: AuditHandoff;
  archivedPreviousDayDir: string | null;
}

interface LibraryIndexEntry {
  id: string;
  createdAt: number;
  width: number;
  height: number;
  deviceName: string;
  platform: 'android' | 'ios' | null;
  caption?: string;
  group?: string;
}

interface LibraryIndexDoc {
  version: number;
  items: LibraryIndexEntry[];
}

function picturesDir(): string {
  if (process.platform === 'linux') {
    try {
      const conf = readFileSync(join(homedir(), '.config', 'user-dirs.dirs'), 'utf8');
      const match = /^XDG_PICTURES_DIR="([^"]+)"/m.exec(conf);
      if (match) return match[1].replace(/^\$HOME/, homedir());
    } catch {
      // No XDG user-dirs file: fall back to ~/Pictures.
    }
  }
  return join(homedir(), 'Pictures');
}

export function defaultLibraryRoot(): string {
  return process.env.PHONEEXPLORER_SCREENSHOT_DIR || join(picturesDir(), 'PhoneExplorer');
}

export function defaultArtefactRoot(libraryRoot = defaultLibraryRoot()): string {
  return process.env.PHONEEXPLORER_ARTEFACT_DIR || join(libraryRoot, 'Artefacts');
}

export function pngDimensions(buf: Buffer): { width: number; height: number } {
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }
  return { width: 1080, height: 2400 };
}

function dayFolder(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function runStamp(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}-${hh}${mm}${ss}`;
}

function slugify(value: string, fallback = 'audit'): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function extractAuditFindings(report: AuditReport): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const step of report.steps) {
    if (!step.ok) {
      findings.push({
        area: 'ui',
        severity: step.optional ? 'warn' : 'error',
        code: `step_failed:${step.action}`,
        detail: `${step.name}: ${step.error || 'Step failed'}`,
      });
    }
    if (step.dom?.horizontalOverflow) {
      findings.push({
        area: 'layout',
        severity: 'error',
        code: 'horizontal_overflow',
        detail: `${step.name}: scrollWidth (${step.dom.scrollWidth}) > clientWidth (${step.dom.clientWidth}) at ${step.dom.url}`,
      });
    }
  }

  if (report.cdp) {
    for (const err of report.cdp.consoleErrors) {
      findings.push({
        area: 'cdp',
        severity: 'error',
        code: 'console_error',
        detail: err.url ? `${err.text} (${err.url})` : err.text,
      });
    }
    for (const ex of report.cdp.exceptions) {
      findings.push({
        area: 'cdp',
        severity: 'error',
        code: 'js_exception',
        detail: ex.url ? `${ex.text} (${ex.url})` : ex.text,
      });
    }
    for (const req of report.cdp.failedRequests) {
      findings.push({
        area: 'cdp',
        severity: 'error',
        code: 'failed_request',
        detail: `${req.status ?? req.errorText ?? 'FAILED'} ${req.method ?? 'GET'} ${req.url}`,
      });
    }
    for (const ws of report.cdp.webSockets) {
      for (const err of ws.errors) {
        findings.push({
          area: 'cdp',
          severity: 'error',
          code: 'websocket_error',
          detail: `${ws.url}: ${err}`,
        });
      }
    }
  }

  if (report.backend) {
    if (!report.backend.parsedOk) {
      findings.push({
        area: 'backend',
        severity: 'error',
        code: 'backend_parse_error',
        detail: report.backend.error || 'Backend command returned invalid JSON',
      });
    } else {
      for (const anomaly of report.backend.anomalies) {
        findings.push({
          area: 'backend',
          severity: anomaly.severity === 'warn' ? 'warn' : 'error',
          code: anomaly.code || 'backend_anomaly',
          detail: anomaly.detail,
        });
      }
    }
  }

  return findings;
}

export function buildNextTaskPrompt(
  report: AuditReport,
  findings: AuditFinding[],
  paths: { runDir: string; artefactHtmlPath: string; reportPath: string },
): string {
  const sc = report.scorecard;
  const header = `PhoneExplorer Audit "${report.specName}" on ${report.serial}: Overall ${sc.overall}/10 (${sc.passed ? 'PASSED' : 'FAILED'}) | UI=${sc.uiFlow} CDP=${sc.cdpHealth ?? 'n/a'} Layout=${sc.layoutIntegrity ?? 'n/a'} Backend=${sc.backendIntegrity ?? 'n/a'}.`;
  const loopNote = report.loop
    ? ` Loop: ${report.loop.attempts} run(s), best run #${report.loop.bestRun}, stop=${report.loop.stopReason}.`
    : '';
  const errors = findings.filter((f) => f.severity === 'error');
  const findingText =
    errors.length > 0
      ? ` Open error findings (${errors.length}): ${errors.map((f) => `[${f.area}:${f.code}] ${f.detail}`).join(' ; ')}.`
      : ' No open error findings.';
  return `${header}${loopNote}${findingText} Inspect artefact at ${paths.artefactHtmlPath} and full JSON report at ${paths.reportPath} (folder ${paths.runDir}).`;
}

function renderAuditArtefactHtml(params: {
  title: string;
  subtitle: string;
  deviceName: string;
  createdAt: number;
  report: AuditReport;
  findings: AuditFinding[];
  sections: Array<{ id: string; title: string; description: string; image: string }>;
}): string {
  const { title, subtitle, deviceName, createdAt, report, findings, sections } = params;
  const sc = report.scorecard;
  const dateStr = new Date(createdAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });

  const loopRows = report.loop
    ? `<section class="panel"><h3>Audit Loop Progression (${escapeHtml(report.loop.stopReason)})</h3><table><thead><tr><th>Run</th><th>Score</th><th>Status</th><th>Anomaly Sum</th><th>Best</th></tr></thead><tbody>${report.loop.runs
        .map(
          (r) =>
            `<tr><td>#${r.run}</td><td>${r.overall}/10</td><td>${r.passed ? 'PASS' : 'FAIL'}</td><td>${r.anomalyMetricSum}</td><td>${r.run === report.loop!.bestRun ? '★ Best' : ''}</td></tr>`,
        )
        .join('')}</tbody></table></section>`
    : '';

  const findingRows =
    findings.length > 0
      ? `<section class="panel"><h3>Findings (${findings.length})</h3><ul>${findings
          .map(
            (f) =>
              `<li><strong class="sev-${escapeHtml(f.severity)}">[${escapeHtml(f.area)} · ${escapeHtml(f.code)}]</strong> ${escapeHtml(f.detail)}</li>`,
          )
          .join('')}</ul></section>`
      : `<section class="panel"><h3>Findings</h3><p>Zero UI, CDP, layout, or backend error findings.</p></section>`;

  const cover = `<section class="page cover">
    <div>
      <div class="cover-mark">PE</div>
      <div class="eyebrow">PHONEEXPLORER · AUDIT ARTEFACT</div>
      <h1>${escapeHtml(title)}</h1>
      <p class="cover-sub">${escapeHtml(subtitle)}</p>
    </div>
    <div class="score-grid">
      <div><span>Overall</span><strong>${sc.overall}/10</strong></div>
      <div><span>UI Flow</span><strong>${sc.uiFlow}</strong></div>
      <div><span>CDP Health</span><strong>${sc.cdpHealth ?? 'n/a'}</strong></div>
      <div><span>Layout</span><strong>${sc.layoutIntegrity ?? 'n/a'}</strong></div>
      <div><span>Backend</span><strong>${sc.backendIntegrity ?? 'n/a'}</strong></div>
      <div><span>Verdict</span><strong>${sc.passed ? 'PASSED' : 'FAILED'}</strong></div>
    </div>
    ${loopRows}
    ${findingRows}
    <dl>
      <div><dt>Device</dt><dd>${escapeHtml(deviceName)} (${escapeHtml(report.serial)})</dd></div>
      <div><dt>Captured</dt><dd>${escapeHtml(dateStr)}</dd></div>
      <div><dt>Views</dt><dd>${sections.length}</dd></div>
    </dl>
  </section>`;

  const pages = sections
    .map(
      (section, index) => `<section class="page shot">
      <header class="page-head">
        <span class="eyebrow">${String(index + 1).padStart(2, '0')} / ${String(sections.length).padStart(2, '0')}</span>
        <span class="brand">PHONEEXPLORER · AUDIT ARTEFACT</span>
      </header>
      <h2>${escapeHtml(section.title)}</h2>
      <p class="lede">${escapeHtml(section.description)}</p>
      <figure><img src="${section.image}" alt="${escapeHtml(section.title)}"/></figure>
      <footer class="page-foot"><span>${escapeHtml(deviceName)}</span><span>${escapeHtml(dateStr)}</span></footer>
    </section>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; --ink:#16181c; --muted:#6d706f; --line:#d9d4c8; --paper:#fffdf8; --accent:#c8ff3d; }
  * { box-sizing:border-box; }
  html,body { margin:0; background:#dedbd2; color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif; }
  .page { width:210mm; min-height:297mm; padding:20mm 18mm 16mm; margin:0 auto 14mm; background:var(--paper); position:relative; page-break-after:always; box-shadow:0 12px 40px rgba(20,22,25,.12); }
  .page:last-child { page-break-after:auto; }
  .cover { display:flex; flex-direction:column; gap:14px; justify-content:space-between; background:#101318; color:#f8f7f1; }
  .cover-mark { width:48px; height:48px; display:grid; place-items:center; border:1px solid rgba(200,255,61,.5); border-radius:14px; color:var(--accent); font-weight:800; margin-bottom:10px; }
  .eyebrow { font-size:9px; letter-spacing:.18em; color:var(--muted); font-weight:700; }
  .cover .eyebrow { color:rgba(255,255,255,.55); }
  h1 { font-family:Georgia,"Times New Roman",serif; font-size:34px; line-height:1.05; margin:6px 0 8px; font-weight:500; }
  h2 { font-family:Georgia,"Times New Roman",serif; font-size:25px; margin:8mm 0 2mm; font-weight:500; }
  h3 { font-size:11px; text-transform:uppercase; letter-spacing:.12em; color:var(--accent); margin:0 0 6px; }
  .cover-sub { font-size:13px; line-height:1.5; color:rgba(255,255,255,.72); margin:0; }
  .score-grid { display:grid; grid-template-columns:repeat(6,1fr); gap:8px; background:rgba(255,255,255,.05); border:1px solid rgba(255,255,255,.12); border-radius:10px; padding:10px 12px; }
  .score-grid div span { display:block; font-size:9px; color:rgba(255,255,255,.55); text-transform:uppercase; letter-spacing:.08em; }
  .score-grid div strong { font-size:17px; color:#fff; }
  .panel { background:rgba(255,255,255,.04); border:1px solid rgba(255,255,255,.1); border-radius:10px; padding:10px 12px; font-size:11.5px; }
  .panel table { width:100%; border-collapse:collapse; font-size:11px; }
  .panel th,.panel td { text-align:left; padding:3px 6px; border-bottom:1px solid rgba(255,255,255,.08); }
  .panel ul { margin:0; padding-left:16px; line-height:1.45; }
  .sev-error { color:#ff6b74; }
  .sev-warn { color:#f2c45c; }
  dl { display:grid; grid-template-columns:repeat(3,1fr); gap:8mm; border-top:1px solid rgba(255,255,255,.14); padding-top:5mm; margin:0; }
  dt { font-size:8px; letter-spacing:.16em; color:rgba(255,255,255,.45); text-transform:uppercase; margin-bottom:4px; }
  dd { margin:0; font-size:12px; color:#fff; }
  .page-head,.page-foot { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:8px; letter-spacing:.13em; color:var(--muted); }
  .brand { font-weight:700; }
  .lede { font-size:11.5px; line-height:1.55; color:#545854; max-width:68ch; margin:0 0 6mm; }
  figure { margin:0; border:1px solid var(--line); background:#f4f1e9; padding:3mm; }
  figure img { display:block; width:100%; max-height:156mm; object-fit:contain; object-position:top center; }
  .page-foot { position:absolute; left:18mm; right:18mm; bottom:12mm; border-top:1px solid var(--line); padding-top:3mm; }
  @media print { html,body { background:#fff; } .page { margin:0; box-shadow:none; } }
</style>
</head>
<body>${cover}${pages}</body>
</html>`;
}

async function writeAtomicJson(target: string, value: unknown): Promise<void> {
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  try {
    await fs.rename(tmp, target);
  } catch {
    await fs.rm(target, { force: true });
    await fs.rename(tmp, target);
  }
}

async function readLibraryIndex(libraryRoot: string): Promise<LibraryIndexDoc> {
  try {
    const raw = await fs.readFile(join(libraryRoot, 'index.json'), 'utf8');
    const parsed = JSON.parse(raw) as Partial<LibraryIndexDoc>;
    if (Array.isArray(parsed.items)) {
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        items: parsed.items,
      };
    }
  } catch {
    // Missing or malformed index starts cleanly.
  }
  return { version: 1, items: [] };
}

function normalizeArtefactForCompare(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return JSON.stringify({ ...parsed, folder: '' });
  } catch {
    return null;
  }
}

async function archiveExistingDayArtefactIfNeeded(
  dayDir: string,
  artefactRoot: string,
): Promise<string | null> {
  const jsonPath = join(dayDir, 'artefact.json');
  const raw = await fs.readFile(jsonPath, 'utf8').catch(() => null);
  if (!raw) return null;

  let dayCreatedAt: number | null = null;
  let createdAt = Date.now();
  let titleSlug = 'previous';
  try {
    const parsed = JSON.parse(raw) as { createdAt?: number; title?: string };
    if (typeof parsed.createdAt === 'number') {
      dayCreatedAt = parsed.createdAt;
      createdAt = parsed.createdAt;
    }
    if (typeof parsed.title === 'string') titleSlug = slugify(parsed.title, 'previous');
  } catch {
    // Use fallback name.
  }

  // Only skip archiving if dayDir/artefact.json still matches the archived run bundle verbatim.
  let handoffCreatedAt: number | null = null;
  const handoffRaw = await fs.readFile(join(dayDir, 'handoff.json'), 'utf8').catch(() => null);
  if (handoffRaw) {
    try {
      const h = JSON.parse(handoffRaw) as Partial<AuditHandoff>;
      if (typeof h.createdAt === 'number') handoffCreatedAt = h.createdAt;
      if (h.artefactDir && h.artefactDir !== dayDir) {
        const bundleArtefactRaw = await fs
          .readFile(join(h.artefactDir, 'artefact.json'), 'utf8')
          .catch(() => null);
        const dayNormalized = normalizeArtefactForCompare(raw);
        const bundleNormalized = bundleArtefactRaw
          ? normalizeArtefactForCompare(bundleArtefactRaw)
          : null;
        if (dayNormalized && bundleNormalized && dayNormalized === bundleNormalized) {
          return null;
        }
      }
    } catch {
      // Fall through and archive safely.
    }
  }

  const archiveDir = join(artefactRoot, 'runs', `archived-${createdAt}-${titleSlug}`);
  await fs.mkdir(archiveDir, { recursive: true });
  const filesToCopy =
    dayCreatedAt !== null && handoffCreatedAt === dayCreatedAt
      ? ['artefact.json', 'artefact.html', 'audit-report.json', 'handoff.json']
      : ['artefact.json', 'artefact.html'];
  for (const name of filesToCopy) {
    const src = join(dayDir, name);
    const data = await fs.readFile(src).catch(() => null);
    if (data) await fs.writeFile(join(archiveDir, name), data);
  }
  return archiveDir;
}

export async function publishAuditToLibrary(
  report: AuditReport,
  options: PublishAuditOptions = {},
): Promise<PublishedAuditArtefact> {
  const libraryRoot = options.libraryRoot || defaultLibraryRoot();
  const artefactRoot = options.artefactRoot || defaultArtefactRoot(libraryRoot);
  const now = new Date();
  const createdAt = now.getTime();
  const day = dayFolder(now);
  const stamp = runStamp(now);
  const specSlug = slugify(report.specName, 'audit');
  const msSuffix = String(createdAt % 1000).padStart(3, '0');
  const runId = `${stamp}-${msSuffix}-${specSlug}`;
  const deviceName = options.deviceName || report.serial;
  const group = options.group || `audit:${specSlug}`;

  const libraryDayDir = join(libraryRoot, day);
  await fs.mkdir(libraryDayDir, { recursive: true });

  const screenshots: PublishedScreenshotRef[] = [];
  const sections: Array<{ id: string; title: string; description: string; image: string }> = [];
  const newIndexEntries: LibraryIndexEntry[] = [];

  for (let i = 0; i < report.steps.length; i += 1) {
    const step = report.steps[i];
    if (!step.screenshotPath) continue;
    const buf = await fs.readFile(step.screenshotPath).catch(() => null);
    if (!buf || buf.length < 24) continue;

    const { width, height } = pngDimensions(buf);
    const stepSlug = slugify(step.name, `step-${i + 1}`);
    const fileName = `PhoneExplorer-audit-${stamp}-${String(i + 1).padStart(2, '0')}-${stepSlug}.png`;
    const libraryPath = join(libraryDayDir, fileName);
    await fs.writeFile(libraryPath, buf);

    const id = `${day}/${fileName}`;
    const domNote = step.dom
      ? `Viewport ${step.dom.innerWidth}x${step.dom.innerHeight} · overflow=${step.dom.horizontalOverflow} · standalone=${step.dom.displayModeStandalone}.`
      : '';
    const statusNote = step.ok ? `PASS (${step.durationMs}ms)` : `FAIL: ${step.error || 'error'}`;
    const caption = `${report.specName} · ${step.name} · ${statusNote}`.slice(0, 200);

    const entryTime = createdAt + i;
    newIndexEntries.push({
      id,
      createdAt: entryTime,
      width,
      height,
      deviceName,
      platform: 'android',
      caption,
      group,
    });
    screenshots.push({ step: step.name, id, libraryPath, caption, width, height });
    sections.push({
      id: `step-${i + 1}-${stepSlug}`,
      title: `${step.index + 1}. ${step.name}`,
      description: [statusNote, step.detail, domNote].filter(Boolean).join(' · ').slice(0, 500),
      image: `data:image/png;base64,${buf.toString('base64')}`,
    });
  }

  if (newIndexEntries.length > 0) {
    const idx = await readLibraryIndex(libraryRoot);
    const seen = new Set(newIndexEntries.map((e) => e.id));
    const merged = [
      ...newIndexEntries.slice().reverse(),
      ...idx.items.filter((item) => !seen.has(item.id)),
    ].slice(0, 300);
    await writeAtomicJson(join(libraryRoot, 'index.json'), {
      version: 1,
      items: merged,
    } satisfies LibraryIndexDoc);
  }

  const runDir = join(artefactRoot, 'runs', runId);
  const dayDir = join(artefactRoot, day);
  await fs.mkdir(runDir, { recursive: true });
  await fs.mkdir(dayDir, { recursive: true });

  const archivedPreviousDayDir = await archiveExistingDayArtefactIfNeeded(dayDir, artefactRoot);

  const findings = extractAuditFindings(report);
  const sc = report.scorecard;
  const title = `${report.specName} · ${sc.overall}/10`;
  const subtitle = `${deviceName} (${report.serial}) · UI=${sc.uiFlow} CDP=${sc.cdpHealth ?? 'n/a'} Layout=${sc.layoutIntegrity ?? 'n/a'} Backend=${sc.backendIntegrity ?? 'n/a'} · ${findings.filter((f) => f.severity === 'error').length} error(s)`;

  const artefactJsonPath = join(runDir, 'artefact.json');
  const artefactHtmlPath = join(runDir, 'artefact.html');
  const reportJsonPath = join(runDir, 'audit-report.json');
  const handoffJsonPath = join(runDir, 'handoff.json');

  const html = renderAuditArtefactHtml({
    title,
    subtitle,
    deviceName,
    createdAt,
    report,
    findings,
    sections,
  });

  const handoff: AuditHandoff = {
    version: 1,
    id: runId,
    specName: report.specName,
    serial: report.serial,
    deviceName,
    createdAt,
    isoTime: now.toISOString(),
    scorecard: report.scorecard,
    loop: report.loop ?? null,
    findings,
    screenshots,
    artefactDir: runDir,
    dayArtefactDir: dayDir,
    artefactHtmlPath,
    artefactJsonPath,
    reportJsonPath,
    handoffJsonPath,
    nextTaskPrompt: buildNextTaskPrompt(report, findings, {
      runDir,
      artefactHtmlPath,
      reportPath: reportJsonPath,
    }),
  };

  for (const targetDir of [runDir, dayDir]) {
    const artefactDoc = {
      version: 1,
      title: title.slice(0, 120),
      subtitle: subtitle.slice(0, 300),
      deviceName: deviceName.slice(0, 120),
      sections,
      createdAt,
      folder: targetDir,
    };
    if (sections.length > 0) {
      await writeAtomicJson(join(targetDir, 'artefact.json'), artefactDoc);
    }
    await fs.writeFile(join(targetDir, 'artefact.html'), html, 'utf8');
    await writeAtomicJson(join(targetDir, 'audit-report.json'), report);
    await writeAtomicJson(join(targetDir, 'handoff.json'), handoff);
  }

  const indexPath = join(artefactRoot, 'audits-index.json');
  const existingAudits = await listPublishedAudits({ artefactRoot, limit: 100 });
  const updatedAudits = [
    handoff,
    ...existingAudits.filter((item) => item.id !== handoff.id),
  ].slice(0, 100);
  await writeAtomicJson(indexPath, { version: 1, audits: updatedAudits });

  return { handoff, archivedPreviousDayDir };
}

export async function listPublishedAudits(
  options: { artefactRoot?: string; limit?: number } = {},
): Promise<AuditHandoff[]> {
  const artefactRoot = options.artefactRoot || defaultArtefactRoot();
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
  try {
    const raw = await fs.readFile(join(artefactRoot, 'audits-index.json'), 'utf8');
    const parsed = JSON.parse(raw) as { audits?: AuditHandoff[] };
    if (Array.isArray(parsed.audits)) {
      return parsed.audits.slice(0, limit);
    }
  } catch {
    // Missing or unreadable index returns empty list.
  }
  return [];
}

export async function loadLatestPublishedAudit(
  options: { artefactRoot?: string; specName?: string } = {},
): Promise<AuditHandoff | null> {
  const audits = await listPublishedAudits({ artefactRoot: options.artefactRoot, limit: 100 });
  if (options.specName && options.specName.trim()) {
    const needle = options.specName.trim().toLowerCase();
    return (
      audits.find((a) => a.specName.toLowerCase().includes(needle)) ?? null
    );
  }
  return audits[0] ?? null;
}
