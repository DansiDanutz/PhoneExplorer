import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { CdpDiagnostics, CdpDomMetrics, CdpFailedRequest, CdpSessionLike } from './cdp-bridge';

const AUDIT_SAFE_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,30}$/;
const AUDIT_BLOCKED_SCHEMES = new Set(['javascript', 'file', 'content', 'data', 'intent', 'android-app']);

function validateAuditUrl(value: string): string {
  if (value.length > 2_000) throw new Error('open_url needs a URL string.');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('open_url needs an absolute URL or deep link.');
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (!AUDIT_SAFE_SCHEME_RE.test(scheme) || AUDIT_BLOCKED_SCHEMES.has(scheme)) {
    throw new Error(`URL scheme "${scheme}" is not allowed.`);
  }
  return value;
}

export type AuditAction =
  | 'launch'
  | 'open_url'
  | 'wait'
  | 'tap_selector'
  | 'tap_text'
  | 'swipe'
  | 'assert_cdp'
  | 'assert_ui'
  | 'screenshot';

export interface AuditStep {
  name?: string;
  action: AuditAction;
  packageId?: string;
  url?: string;
  selector?: string;
  text?: string;
  exact?: boolean;
  direction?: 'up' | 'down' | 'left' | 'right';
  expression?: string;
  contains?: string[];
  notContains?: string[];
  capture?: string;
  ms?: number;
  timeoutMs?: number;
  optional?: boolean;
}

export interface AuditSpec {
  name: string;
  description?: string;
  appPackage: string;
  cdpUrlFilter?: string;
  cdpSocket?: string;
  clearCdpAfterLaunch?: boolean;
  maxConsoleErrors?: number;
  maxExceptions?: number;
  maxFailedRequests?: number;
  ignoreRequestUrlPatterns?: string[];
  allowBackendAnomalies?: string[];
  backendCommand?: string[];
  steps: AuditStep[];
}

export interface AuditStepResult {
  index: number;
  name: string;
  action: AuditAction;
  ok: boolean;
  optional: boolean;
  durationMs: number;
  detail?: string;
  error?: string;
  screenshotPath?: string;
  dom?: CdpDomMetrics;
}

export interface AuditBackendAnomaly {
  code: string;
  severity: string;
  detail: string;
}

export interface AuditBackendResult {
  command: string[];
  exitCode: number;
  ok: boolean;
  parsedOk: boolean;
  summary?: Record<string, unknown>;
  anomalies: AuditBackendAnomaly[];
  rawOutput?: string;
  error?: string;
}

export interface AuditScorecard {
  overall: number;
  passed: boolean;
  uiFlow: number;
  cdpHealth: number | null;
  layoutIntegrity: number | null;
  backendIntegrity: number | null;
  counts: {
    requiredTotal: number;
    requiredPassed: number;
    optionalTotal: number;
    optionalPassed: number;
    consoleErrors: number;
    consoleWarnings: number;
    exceptions: number;
    failedRequests: number;
    ignoredFailedRequests: number;
    webSockets: number;
    webSocketErrors: number;
    horizontalOverflows: number;
    backendUnexpectedErrors: number;
  };
}

export interface AuditLoopRunEntry {
  run: number;
  overall: number;
  passed: boolean;
  anomalyMetricSum: number;
  improved: boolean;
  durationMs: number;
  outputDir: string | null;
}

export interface AuditLoopSummary {
  targetScore: number;
  maxRuns: number;
  delayMs: number;
  plateauRuns: number;
  attempts: number;
  bestRun: number;
  bestScore: number;
  bestPassed: boolean;
  stopReason: 'target_reached' | 'plateau' | 'max_runs';
  runs: AuditLoopRunEntry[];
}

export interface AuditLoopOptions {
  targetScore?: number;
  maxRuns?: number;
  delayMs?: number;
  plateauRuns?: number;
  onRunComplete?: (entry: AuditLoopRunEntry, report: AuditReport, isBest: boolean) => void | Promise<void>;
}

export interface AuditLoopResult {
  bestReport: AuditReport;
  latestReport: AuditReport;
  loop: AuditLoopSummary;
}

export interface AuditReport {
  specName: string;
  serial: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  outputDir: string | null;
  steps: AuditStepResult[];
  cdp: CdpDiagnostics | null;
  backend: AuditBackendResult | null;
  scorecard: AuditScorecard;
  loop?: AuditLoopSummary;
}

export interface AuditRuntime {
  serial: string;
  outputDir?: string;
  skipBackend?: boolean;
  launch(packageId: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  tap(x: number, y: number): Promise<void>;
  swipe(direction: 'up' | 'down' | 'left' | 'right'): Promise<void>;
  screenshot(): Promise<Buffer>;
  dumpXml?(): Promise<string>;
  ocrScreen?(): Promise<Array<{ text: string; x: number; y: number }>>;
  attachCdp?(urlFilter?: string, socket?: string): Promise<CdpSessionLike>;
  runBackendCommand?(command: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

const CDP_ACTIONS = new Set<AuditAction>(['tap_selector', 'assert_cdp']);

function clampScore(value: number): number {
  return Math.max(0, Math.min(10, Math.round(value * 10) / 10));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

export function findXmlTextCenter(
  xml: string,
  targetText: string,
  exact = false,
): { x: number; y: number; matched: string } | null {
  const needle = targetText.trim().toLowerCase();
  if (!needle) return null;
  const nodeRe = /<node\s+([^>]+?)>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = parseAttrs(m[1]);
    const candidates = [attrs.text ?? '', attrs['content-desc'] ?? ''].filter(Boolean);
    for (const candidate of candidates) {
      const low = candidate.trim().toLowerCase();
      const hit = exact ? low === needle : low.includes(needle);
      if (!hit) continue;
      const boundsMatch = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attrs.bounds ?? '');
      if (!boundsMatch) continue;
      const x1 = Number(boundsMatch[1]);
      const y1 = Number(boundsMatch[2]);
      const x2 = Number(boundsMatch[3]);
      const y2 = Number(boundsMatch[4]);
      if (x2 <= x1 || y2 <= y1) continue;
      return {
        x: Math.round((x1 + x2) / 2),
        y: Math.round((y1 + y2) / 2),
        matched: candidate.trim(),
      };
    }
  }
  return null;
}

export function extractXmlTexts(xml: string): string[] {
  const out: string[] = [];
  const nodeRe = /<node\s+([^>]+?)>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = parseAttrs(m[1]);
    if (attrs.text) out.push(attrs.text.trim());
    if (attrs['content-desc']) out.push(attrs['content-desc'].trim());
  }
  return out.filter(Boolean);
}

function findOcrTextCenter(
  boxes: Array<{ text: string; x: number; y: number }>,
  targetText: string,
  exact = false,
): { x: number; y: number; matched: string } | null {
  const needle = targetText.trim().toLowerCase();
  if (!needle) return null;
  for (const box of boxes) {
    const text = box.text.trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    if (exact ? lower === needle : lower.includes(needle)) {
      return { x: box.x, y: box.y, matched: text };
    }
  }
  return null;
}

function matchesAnyPattern(url: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  for (const pattern of patterns) {
    if (!pattern) continue;
    try {
      if (new RegExp(pattern, 'i').test(url)) return true;
    } catch {
      if (url.toLowerCase().includes(pattern.toLowerCase())) return true;
    }
  }
  return false;
}

function sanitizeCaptureName(name: string, index: number): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || `step-${String(index + 1).padStart(2, '0')}`;
}

export async function execBackendCommand(
  command: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (command.length === 0) {
    return { exitCode: 1, stdout: '', stderr: 'Empty backendCommand.' };
  }
  const [bin, ...args] = command;
  return await new Promise((resolve) => {
    execFile(bin, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code =
        error && typeof (error as NodeJS.ErrnoException).code === 'number'
          ? Number((error as NodeJS.ErrnoException).code)
          : error
            ? 1
            : 0;
      resolve({
        exitCode: code,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

export function scoreAuditReport(
  spec: AuditSpec,
  steps: AuditStepResult[],
  cdp: CdpDiagnostics | null,
  backend: AuditBackendResult | null,
  cdpAttachFailed = false,
): AuditScorecard {
  const required = steps.filter((s) => !s.optional);
  const optional = steps.filter((s) => s.optional);
  const requiredPassed = required.filter((s) => s.ok).length;
  const optionalPassed = optional.filter((s) => s.ok).length;
  const uiFlow = required.length > 0 ? clampScore((10 * requiredPassed) / required.length) : 10;

  let cdpHealth: number | null = null;
  const failedRequests: CdpFailedRequest[] = [];
  let ignoredFailedRequests = 0;
  let webSocketErrors = 0;

  if (cdp) {
    for (const req of cdp.failedRequests) {
      if (matchesAnyPattern(req.url, spec.ignoreRequestUrlPatterns)) ignoredFailedRequests += 1;
      else failedRequests.push(req);
    }
    const maxConsoleErrors = spec.maxConsoleErrors ?? 0;
    const maxExceptions = spec.maxExceptions ?? 0;
    const maxFailedRequests = spec.maxFailedRequests ?? 0;
    const excessConsole = Math.max(0, cdp.consoleErrors.length - maxConsoleErrors);
    const excessExceptions = Math.max(0, cdp.exceptions.length - maxExceptions);
    const excessFailed = Math.max(0, failedRequests.length - maxFailedRequests);
    webSocketErrors = cdp.webSockets.reduce((sum, ws) => sum + ws.errors.length, 0);
    cdpHealth = clampScore(
      10 - excessConsole * 2.5 - excessExceptions * 2.5 - excessFailed * 2.0 - webSocketErrors * 1.5,
    );
  } else if (cdpAttachFailed) {
    cdpHealth = 0;
  }

  const domSteps = steps.filter((s) => Boolean(s.dom));
  const horizontalOverflows = domSteps.filter((s) => s.dom?.horizontalOverflow).length;
  const layoutIntegrity = domSteps.length > 0 ? clampScore(10 - horizontalOverflows * 2.5) : null;

  let backendIntegrity: number | null = null;
  let backendUnexpectedErrors = 0;
  if (backend) {
    if (!backend.parsedOk) {
      backendIntegrity = 0;
      backendUnexpectedErrors = 1;
    } else {
      const allowed = new Set(spec.allowBackendAnomalies ?? []);
      const unexpected = backend.anomalies.filter(
        (a) => a.severity === 'error' && !allowed.has(a.code),
      );
      const explainedByAllowed = backend.anomalies.some((a) => allowed.has(a.code));
      backendUnexpectedErrors = unexpected.length;
      if (backendUnexpectedErrors > 0) {
        backendIntegrity = clampScore(10 - backendUnexpectedErrors * 3);
      } else if (!backend.ok && !explainedByAllowed) {
        backendIntegrity = 7;
        backendUnexpectedErrors = 1;
      } else {
        backendIntegrity = 10;
      }
    }
  }

  const components: Array<{ score: number; weight: number }> = [{ score: uiFlow, weight: 0.4 }];
  if (cdpHealth !== null) components.push({ score: cdpHealth, weight: 0.25 });
  if (layoutIntegrity !== null) components.push({ score: layoutIntegrity, weight: 0.15 });
  if (backendIntegrity !== null) components.push({ score: backendIntegrity, weight: 0.2 });

  const totalWeight = components.reduce((sum, c) => sum + c.weight, 0);
  const overall =
    totalWeight > 0
      ? clampScore(components.reduce((sum, c) => sum + c.score * c.weight, 0) / totalWeight)
      : 10;

  const passed =
    requiredPassed === required.length &&
    !cdpAttachFailed &&
    (cdpHealth === null || cdpHealth === 10) &&
    horizontalOverflows === 0 &&
    backendUnexpectedErrors === 0;

  return {
    overall,
    passed,
    uiFlow,
    cdpHealth,
    layoutIntegrity,
    backendIntegrity,
    counts: {
      requiredTotal: required.length,
      requiredPassed,
      optionalTotal: optional.length,
      optionalPassed,
      consoleErrors: cdp?.consoleErrors.length ?? 0,
      consoleWarnings: cdp?.consoleWarnings.length ?? 0,
      exceptions: cdp?.exceptions.length ?? 0,
      failedRequests: failedRequests.length,
      ignoredFailedRequests,
      webSockets: cdp?.webSockets.length ?? 0,
      webSocketErrors,
      horizontalOverflows,
      backendUnexpectedErrors,
    },
  };
}

export async function runAuditSpec(spec: AuditSpec, runtime: AuditRuntime): Promise<AuditReport> {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const outputDir = runtime.outputDir ? runtime.outputDir : null;
  if (outputDir) {
    await fs.mkdir(outputDir, { recursive: true });
  }

  let cdpSession: CdpSessionLike | null = null;
  let cdpAttachFailed = false;
  const currentCdp = (): CdpSessionLike | null => cdpSession;
  const ensureCdp = async (): Promise<CdpSessionLike> => {
    if (cdpSession) return cdpSession;
    if (!runtime.attachCdp) {
      cdpAttachFailed = true;
      throw new Error('CDP bridge is not configured on this runtime.');
    }
    try {
      cdpSession = await runtime.attachCdp(spec.cdpUrlFilter, spec.cdpSocket);
      return cdpSession;
    } catch (error) {
      cdpAttachFailed = true;
      throw error;
    }
  };

  const captureShot = async (label: string, index: number): Promise<string | undefined> => {
    if (!outputDir) return undefined;
    const png = await runtime.screenshot();
    const file = join(outputDir, `${sanitizeCaptureName(label, index)}.png`);
    await fs.writeFile(file, png);
    return file;
  };

  const stepsOut: AuditStepResult[] = [];

  try {
    for (let i = 0; i < spec.steps.length; i += 1) {
      const step = spec.steps[i];
      const name = step.name || `${step.action}#${i + 1}`;
      const stepStart = Date.now();
      let ok = true;
      let detail: string | undefined;
      let errorMsg: string | undefined;
      let screenshotPath: string | undefined;
      let dom: CdpDomMetrics | undefined;

      try {
        switch (step.action) {
          case 'launch': {
            const pkg = step.packageId || spec.appPackage;
            if (!/^[A-Za-z0-9_.]+$/.test(pkg)) {
              throw new Error(`Invalid Android package name: ${pkg}`);
            }
            await runtime.launch(pkg);
            await sleep(step.ms ?? 1500);
            if (runtime.attachCdp && (spec.cdpUrlFilter || spec.steps.some((s) => CDP_ACTIONS.has(s.action)))) {
              const session = await ensureCdp();
              if (spec.clearCdpAfterLaunch) session.clearDiagnostics();
            }
            detail = `Launched ${pkg}`;
            break;
          }
          case 'open_url': {
            if (!step.url) throw new Error('open_url step requires url.');
            const isHashUrl = step.url.startsWith('#');
            if (!isHashUrl) validateAuditUrl(step.url);
            const isHttpUrl = /^https?:\/\//i.test(step.url);
            const specUsesCdp = Boolean(
              spec.cdpUrlFilter || spec.cdpSocket || spec.steps.some((s) => CDP_ACTIONS.has(s.action)),
            );
            if (isHashUrl) {
              const session = await ensureCdp();
              await session.evaluate(`location.hash = ${JSON.stringify(step.url)}`, false);
            } else if (isHttpUrl && runtime.attachCdp && (cdpSession || specUsesCdp)) {
              let session: CdpSessionLike | null = cdpSession;
              if (!session) {
                try {
                  session = await runtime.attachCdp(spec.cdpUrlFilter, spec.cdpSocket);
                  cdpSession = session;
                } catch {
                  session = null;
                }
              }
              if (session) {
                await session.navigate(step.url);
              } else {
                await runtime.openUrl(step.url);
              }
            } else {
              await runtime.openUrl(step.url);
            }
            await sleep(step.ms ?? 1200);
            detail = `Opened ${step.url}`;
            break;
          }
          case 'wait': {
            if (step.expression) {
              const session = await ensureCdp();
              const deadline = Date.now() + (step.timeoutMs ?? 10_000);
              let matched = false;
              while (Date.now() < deadline) {
                const value = await session.evaluate<unknown>(step.expression, true);
                if (value) {
                  matched = true;
                  break;
                }
                await sleep(250);
              }
              if (!matched) throw new Error(`Timed out waiting for CDP condition: ${step.expression}`);
              detail = 'CDP wait condition met';
            } else if (step.text) {
              if (!runtime.dumpXml && !currentCdp() && !runtime.ocrScreen) {
                throw new Error(
                  `Cannot wait for text "${step.text}": no UI hierarchy, CDP, or OCR backend available.`,
                );
              }
              const deadline = Date.now() + (step.timeoutMs ?? 10_000);
              let found = false;
              while (Date.now() < deadline) {
                if (runtime.dumpXml) {
                  const xml = await runtime.dumpXml();
                  if (findXmlTextCenter(xml, step.text)) {
                    found = true;
                    break;
                  }
                }
                const activeCdp = currentCdp();
                if (activeCdp) {
                  const bodyText = await activeCdp.evaluate<string>(
                    'document.body ? document.body.innerText : ""',
                    false,
                  );
                  if (bodyText.toLowerCase().includes(step.text.toLowerCase())) {
                    found = true;
                    break;
                  }
                }
                if (runtime.ocrScreen) {
                  const ocrBoxes = await runtime.ocrScreen();
                  if (findOcrTextCenter(ocrBoxes, step.text, Boolean(step.exact))) {
                    found = true;
                    break;
                  }
                }
                await sleep(300);
              }
              if (!found) throw new Error(`Timed out waiting for text "${step.text}"`);
              detail = `Saw text "${step.text}"`;
            } else {
              await sleep(step.ms ?? 1000);
              detail = `Waited ${step.ms ?? 1000}ms`;
            }
            break;
          }
          case 'tap_selector': {
            if (!step.selector) throw new Error('tap_selector step requires selector.');
            const session = await ensureCdp();
            const deadline = Date.now() + (step.timeoutMs ?? 8_000);
            let clickedLabel: string | null = null;
            while (Date.now() <= deadline) {
              const result = await session.evaluate<{ clicked: boolean; label: string }>(
                `(() => {
                  const list = [...document.querySelectorAll(${JSON.stringify(step.selector)})];
                  const needle = ${JSON.stringify((step.text ?? '').trim().toLowerCase())};
                  const el = needle
                    ? list.find((node) => (node.textContent || '').trim().toLowerCase().includes(needle))
                    : list[0];
                  if (!el) return { clicked: false, label: '' };
                  const rect = el.getBoundingClientRect();
                  if (rect.width <= 0 && rect.height <= 0) return { clicked: false, label: '' };
                  el.scrollIntoView({ block: 'center', inline: 'center' });
                  el.click();
                  return { clicked: true, label: (el.textContent || '').trim().slice(0, 80) };
                })()`,
                false,
              );
              if (result?.clicked) {
                clickedLabel = result.label || step.selector;
                break;
              }
              await sleep(250);
            }
            if (!clickedLabel) {
              throw new Error(
                `Selector "${step.selector}"${step.text ? ` with text "${step.text}"` : ''} did not match a visible element.`,
              );
            }
            await sleep(step.ms ?? 800);
            detail = `Tapped ${clickedLabel}`;
            break;
          }
          case 'tap_text': {
            if (!step.text) throw new Error('tap_text step requires text.');
            if (!runtime.dumpXml && !currentCdp() && !runtime.attachCdp && !runtime.ocrScreen) {
              throw new Error(
                `Cannot tap text "${step.text}": no UI hierarchy, CDP, or OCR backend available.`,
              );
            }
            let tapped = false;
            let probedCdp = false;
            const deadline = Date.now() + (step.timeoutMs ?? 6_000);
            while (Date.now() <= deadline && !tapped) {
              if (runtime.dumpXml) {
                const xml = await runtime.dumpXml();
                const hit = findXmlTextCenter(xml, step.text, Boolean(step.exact));
                if (hit) {
                  await runtime.tap(hit.x, hit.y);
                  detail = `Tapped "${hit.matched}" at (${hit.x}, ${hit.y})`;
                  tapped = true;
                  break;
                }
              }
              // A native app may expose an attach hook without a DevTools socket.
              // Only required CDP failures count against the audit score.
              if (!currentCdp() && runtime.attachCdp && !probedCdp) {
                probedCdp = true;
                if (runtime.ocrScreen) {
                  cdpSession = await runtime.attachCdp(spec.cdpUrlFilter, spec.cdpSocket).catch(() => null);
                } else {
                  await ensureCdp();
                }
              }
              const session = currentCdp();
              if (session) {
                const domHit = await session.evaluate<{ clicked: boolean; label: string }>(
                  `(() => {
                    const needle = ${JSON.stringify(step.text.trim().toLowerCase())};
                    const exact = ${JSON.stringify(Boolean(step.exact))};
                    const els = [...document.querySelectorAll('button, a, [role="button"], .me-row, .tl-btn')];
                    const hit = els.find((el) => {
                      const t = (el.textContent || '').trim().toLowerCase();
                      return exact ? t === needle : t.includes(needle);
                    });
                    if (!hit) return { clicked: false, label: '' };
                    hit.scrollIntoView({ block: 'center', inline: 'center' });
                    hit.click();
                    return { clicked: true, label: (hit.textContent || '').trim().slice(0, 80) };
                  })()`,
                  false,
                );
                if (domHit?.clicked) {
                  detail = `Tapped DOM element "${domHit.label}"`;
                  tapped = true;
                  break;
                }
              }
              if (runtime.ocrScreen) {
                const ocrHit = findOcrTextCenter(
                  await runtime.ocrScreen(),
                  step.text,
                  Boolean(step.exact),
                );
                if (ocrHit) {
                  await runtime.tap(ocrHit.x, ocrHit.y);
                  detail = `Tapped OCR "${ocrHit.matched}" at (${ocrHit.x}, ${ocrHit.y})`;
                  tapped = true;
                  break;
                }
              }
              await sleep(250);
            }
            if (!tapped) throw new Error(`Could not find text target "${step.text}".`);
            await sleep(step.ms ?? 800);
            break;
          }
          case 'swipe': {
            const dir = step.direction ?? 'up';
            await runtime.swipe(dir);
            await sleep(step.ms ?? 600);
            detail = `Swiped ${dir}`;
            break;
          }
          case 'assert_cdp': {
            if (!step.expression) throw new Error('assert_cdp step requires expression.');
            const session = await ensureCdp();
            const deadline = Date.now() + (step.timeoutMs ?? 8_000);
            let value: unknown = false;
            let lastError: string | undefined;
            while (true) {
              try {
                lastError = undefined;
                value = await session.evaluate<unknown>(step.expression, true);
              } catch (err) {
                lastError = err instanceof Error ? err.message : String(err);
                value = false;
              }
              if (value && typeof value === 'object' && 'ok' in (value as Record<string, unknown>)) {
                if ((value as Record<string, unknown>).ok) break;
              } else if (value) {
                break;
              }
              if (Date.now() >= deadline) {
                throw new Error(
                  lastError ||
                    `CDP assertion failed (${typeof value === 'object' ? JSON.stringify(value) : String(value)})`,
                );
              }
              await sleep(250);
            }
            detail = typeof value === 'object' ? JSON.stringify(value) : String(value);
            break;
          }
          case 'assert_ui': {
            const texts: string[] = [];
            let readable = false;
            if (runtime.dumpXml) {
              texts.push(...extractXmlTexts(await runtime.dumpXml()));
              readable = true;
            }
            const uiCdp = currentCdp();
            if (uiCdp) {
              const body = await uiCdp.evaluate<string>('document.body ? document.body.innerText : ""', false);
              if (body) texts.push(body);
              readable = true;
            }
            if (runtime.ocrScreen && (!runtime.dumpXml || texts.length === 0)) {
              const ocrBoxes = await runtime.ocrScreen();
              texts.push(...ocrBoxes.map((box) => box.text.trim()).filter(Boolean));
              readable = true;
            }
            if (
              !readable ||
              (texts.length === 0 &&
                (step.notContains?.length ?? 0) > 0 &&
                (step.contains?.length ?? 0) === 0)
            ) {
              throw new Error('Cannot evaluate assert_ui: screen returned no readable text.');
            }
            const joined = texts.join('\n').toLowerCase();
            for (const expected of step.contains ?? []) {
              if (!joined.includes(expected.toLowerCase())) {
                throw new Error(`Expected UI text to contain "${expected}".`);
              }
            }
            for (const forbidden of step.notContains ?? []) {
              if (joined.includes(forbidden.toLowerCase())) {
                throw new Error(`Expected UI text NOT to contain "${forbidden}".`);
              }
            }
            detail = `UI text checks passed (${(step.contains ?? []).length} contains, ${(step.notContains ?? []).length} notContains)`;
            break;
          }
          case 'screenshot': {
            await sleep(step.ms ?? 250);
            screenshotPath = await captureShot(step.capture || name, i);
            detail = screenshotPath ? `Saved ${screenshotPath}` : 'Captured (no outputDir)';
            break;
          }
          default:
            throw new Error(`Unknown audit action: ${String(step.action)}`);
        }

        if (step.capture && step.action !== 'screenshot') {
          screenshotPath = await captureShot(step.capture, i);
        }

        const domCdp = currentCdp();
        if (domCdp && ['launch', 'open_url', 'tap_selector', 'tap_text', 'assert_cdp', 'screenshot'].includes(step.action)) {
          dom = await domCdp.domMetrics().catch(() => undefined);
        }
      } catch (err) {
        ok = false;
        errorMsg = err instanceof Error ? err.message : String(err);
        if (step.capture) {
          screenshotPath = await captureShot(`${step.capture}-error`, i).catch(() => undefined);
        }
      }

      stepsOut.push({
        index: i,
        name,
        action: step.action,
        ok,
        optional: Boolean(step.optional),
        durationMs: Date.now() - stepStart,
        detail,
        error: errorMsg,
        screenshotPath,
        dom,
      });

      if (!ok && !step.optional && step.action === 'launch') {
        break;
      }
    }

    let backend: AuditBackendResult | null = null;
    if (spec.backendCommand && spec.backendCommand.length > 0 && !runtime.skipBackend) {
      const runner = runtime.runBackendCommand ?? execBackendCommand;
      const res = await runner(spec.backendCommand);
      const combined = (res.stdout || res.stderr || '').trim();
      try {
        const parsed = JSON.parse(combined) as Record<string, unknown>;
        const anomalies = Array.isArray(parsed.anomalies)
          ? (parsed.anomalies as Array<Record<string, unknown>>).map((a) => ({
              code: String(a.code ?? ''),
              severity: String(a.severity ?? 'error'),
              detail: String(a.detail ?? ''),
            }))
          : [];
        backend = {
          command: spec.backendCommand,
          exitCode: res.exitCode,
          ok: Boolean(parsed.ok),
          parsedOk: true,
          summary: parsed,
          anomalies,
        };
      } catch (error) {
        backend = {
          command: spec.backendCommand,
          exitCode: res.exitCode,
          ok: false,
          parsedOk: false,
          anomalies: [],
          rawOutput: combined.slice(0, 2000),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const finalCdp = currentCdp();
    const cdp = finalCdp ? finalCdp.snapshotDiagnostics() : null;
    const finishedAtMs = Date.now();
    const scorecard = scoreAuditReport(spec, stepsOut, cdp, backend, cdpAttachFailed);

    const report: AuditReport = {
      specName: spec.name,
      serial: runtime.serial,
      startedAt,
      finishedAt: new Date(finishedAtMs).toISOString(),
      durationMs: finishedAtMs - startedAtMs,
      outputDir,
      steps: stepsOut,
      cdp,
      backend,
      scorecard,
    };

    if (outputDir) {
      await fs.writeFile(join(outputDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    }

    return report;
  } finally {
    const closingCdp = currentCdp();
    if (closingCdp) {
      await closingCdp.close().catch(() => undefined);
    }
  }
}

export function extractAnomalyMetricSum(report: AuditReport): number {
  const c = report.scorecard.counts;
  let total =
    c.consoleErrors +
    c.exceptions +
    c.failedRequests +
    c.webSocketErrors +
    c.horizontalOverflows +
    Math.max(0, c.requiredTotal - c.requiredPassed);

  if (report.backend) {
    if (!report.backend.parsedOk) {
      total += 10;
    } else {
      for (const anomaly of report.backend.anomalies) {
        if (anomaly.severity !== 'error') continue;
        const m = /^\s*(\d+)/.exec(anomaly.detail);
        total += m ? Number(m[1]) : 1;
      }
    }
  }
  return total;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export async function runAuditLoop(
  spec: AuditSpec,
  runtime: AuditRuntime,
  options: AuditLoopOptions = {},
): Promise<AuditLoopResult> {
  const targetScore = Math.max(1, Math.min(10, Number(options.targetScore ?? 10)));
  const maxRuns = clampInt(options.maxRuns, 5, 1, 20);
  const delayMs = clampInt(options.delayMs, 15_000, 0, 300_000);
  const plateauRuns = clampInt(options.plateauRuns, 2, 1, 10);

  if (runtime.outputDir) {
    await fs.mkdir(runtime.outputDir, { recursive: true });
  }

  const runs: AuditLoopRunEntry[] = [];
  let bestReport: AuditReport | null = null;
  let latestReport: AuditReport | null = null;
  let bestRun = 1;
  let bestScore = -1;
  let bestPassed = false;
  let bestMetricSum = Number.POSITIVE_INFINITY;
  let nonImprovingRuns = 0;
  let stopReason: AuditLoopSummary['stopReason'] = 'max_runs';

  for (let run = 1; run <= maxRuns; run += 1) {
    const runOutputDir = runtime.outputDir
      ? join(runtime.outputDir, `run-${String(run).padStart(2, '0')}`)
      : undefined;
    const report = await runAuditSpec(spec, { ...runtime, outputDir: runOutputDir });
    latestReport = report;

    const score = report.scorecard.overall;
    const passed = report.scorecard.passed;
    const metricSum = extractAnomalyMetricSum(report);

    const isFirst = bestReport === null;
    const strictlyBetterScore =
      score > bestScore || (passed && !bestPassed && score >= bestScore);
    const sameScoreLowerMetrics =
      score === bestScore && passed === bestPassed && metricSum < bestMetricSum;
    const sameTie =
      score === bestScore && passed === bestPassed && metricSum === bestMetricSum;
    const improved = isFirst || strictlyBetterScore || sameScoreLowerMetrics;

    if (improved) {
      bestReport = report;
      bestRun = run;
      bestScore = score;
      bestPassed = passed;
      bestMetricSum = metricSum;
      nonImprovingRuns = 0;
    } else {
      if (sameTie) {
        bestReport = report;
        bestRun = run;
      }
      nonImprovingRuns += 1;
    }

    const entry: AuditLoopRunEntry = {
      run,
      overall: score,
      passed,
      anomalyMetricSum: metricSum,
      improved,
      durationMs: report.durationMs,
      outputDir: report.outputDir,
    };
    runs.push(entry);

    if (options.onRunComplete) {
      await options.onRunComplete(entry, report, bestRun === run);
    }

    if (score >= targetScore && passed) {
      stopReason = 'target_reached';
      break;
    }
    if (!isFirst && nonImprovingRuns >= plateauRuns) {
      stopReason = 'plateau';
      break;
    }
    if (run < maxRuns && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  const finalBest = bestReport!;
  const finalLatest = latestReport!;
  const summary: AuditLoopSummary = {
    targetScore,
    maxRuns,
    delayMs,
    plateauRuns,
    attempts: runs.length,
    bestRun,
    bestScore,
    bestPassed,
    stopReason,
    runs,
  };
  finalBest.loop = summary;
  finalLatest.loop = summary;

  if (runtime.outputDir) {
    await fs.writeFile(
      join(runtime.outputDir, 'report.json'),
      JSON.stringify(finalBest, null, 2),
      'utf8',
    );
  }

  return { bestReport: finalBest, latestReport: finalLatest, loop: summary };
}
