import type { KeyAction, OcrBox, PhoneUiNode, SafetyMode } from '../../../shared/types';
import { ActionSafetyGuard, classifyActionRisk } from '../safety-guard';
import { DEFAULT_MAX_SWIPES, DEFAULT_TIMEOUT_MS, type Direction, type FlowStep, type Point } from './flow';
import {
  buildSnapshot,
  describeSelector,
  findInOcr,
  findInSnapshot,
  formatSnapshot,
  type Selector,
  type SnapshotEntry,
} from './selectors';

/** Everything the runner needs from the phone, in normalized 0..1 coordinates. */
export interface AutomationDriver {
  dumpUi(): Promise<PhoneUiNode[]>;
  ocrScreen(): Promise<OcrBox[]>;
  tap(x: number, y: number): Promise<void>;
  longPress(x: number, y: number): Promise<void>;
  swipe(x1: number, y1: number, x2: number, y2: number, durationMs: number): Promise<void>;
  press(key: KeyAction): Promise<void>;
  typeText(text: string): Promise<void>;
  openApp(packageName: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  screenshot(label: string): Promise<{ id: string }>;
  sleep(ms: number): Promise<void>;
}

export interface AutomationOptions {
  now?: () => number;
  pollIntervalMs?: number;
  /** Pause after an action that changes the screen, so the next read is stable. */
  settleMs?: number;
  /** Hard cap on a whole flow so an abandoned run cannot drive the phone for long. */
  flowDeadlineMs?: number;
  safetyMode?: SafetyMode;
}

export interface ActionSafetyOptions {
  safetyMode?: SafetyMode;
  allowDestructive?: boolean;
  confirmMoney?: boolean;
  goal?: string;
}

export const DEFAULT_FLOW_DEADLINE_MS = 600_000;

export interface Located {
  label: string;
  center: Point;
  source: 'snapshot' | 'ui' | 'ocr';
}

export interface StepResult {
  index: number;
  command: FlowStep['kind'];
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  detail?: string;
  error?: string;
}

export interface FlowReport {
  passed: boolean;
  durationMs: number;
  steps: StepResult[];
  screenshots: string[];
  failureSnapshot?: string;
  failureScreenshotId?: string;
}

const SWIPE_MS = 320;
const MATCH_LIMIT = 2_000;
const ERROR_PREVIEW_LINES = 30;
/** Below this many labelled elements the screen is likely a canvas; try OCR. */
const SPARSE_TREE = 5;

/** Finger movement for a swipe in a direction (Maestro semantics). */
export function swipeVector(direction: Direction): { from: Point; to: Point } {
  switch (direction) {
    case 'up':
      return { from: { x: 0.5, y: 0.75 }, to: { x: 0.5, y: 0.35 } };
    case 'down':
      return { from: { x: 0.5, y: 0.35 }, to: { x: 0.5, y: 0.75 } };
    case 'left':
      return { from: { x: 0.8, y: 0.5 }, to: { x: 0.2, y: 0.5 } };
    case 'right':
      return { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 } };
  }
}

const OPPOSITE: Record<Direction, Direction> = { up: 'down', down: 'up', left: 'right', right: 'left' };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class PhoneAutomation {
  private lastSnapshot: SnapshotEntry[] = [];
  private readonly safetyGuard = new ActionSafetyGuard();
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly settleMs: number;
  private readonly flowDeadlineMs: number;
  private readonly defaultSafetyMode: SafetyMode;

  constructor(
    private readonly driver: AutomationDriver,
    options: AutomationOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.settleMs = options.settleMs ?? 400;
    this.flowDeadlineMs = options.flowDeadlineMs ?? DEFAULT_FLOW_DEADLINE_MS;
    this.defaultSafetyMode = options.safetyMode ?? 'auto';
  }

  /** Refs point at coordinates; once the screen changes they are no longer safe. */
  invalidateRefs(): void {
    this.lastSnapshot = [];
  }

  /** Compact, ref-addressable list of what is on screen. Degrades to OCR on iOS/canvas screens. */
  async snapshot(options: { includeAll?: boolean; ocr?: boolean } = {}): Promise<{
    elements: SnapshotEntry[];
    text: string;
    ocr?: OcrBox[];
  }> {
    let elements: SnapshotEntry[] = [];
    let uiError: unknown = null;
    try {
      elements = buildSnapshot(await this.driver.dumpUi(), { includeAll: options.includeAll });
    } catch (error) {
      uiError = error;
    }

    let ocr: OcrBox[] | undefined;
    if (options.ocr || elements.length === 0) {
      try {
        ocr = await this.driver.ocrScreen();
      } catch (ocrError) {
        if (uiError && elements.length === 0) throw uiError;
        if (options.ocr) throw ocrError;
      }
      if (elements.length === 0 && ocr && ocr.length > 0) {
        elements = ocr.map((box, index) => ({
          ref: `@e${index + 1}`,
          role: 'OcrText',
          id: `ocr-${index + 1}`,
          resourceId: '',
          label: box.text,
          center: box.center,
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          clickable: true,
          enabled: true,
          selected: false,
          scrollable: false,
        }));
      }
    }

    this.lastSnapshot = elements;
    return { elements, text: formatSnapshot(elements), ...(ocr ? { ocr } : {}) };
  }

  /** Find an element now: refs use the last snapshot, everything else a fresh dump, then OCR. */
  async locate(selector: Selector): Promise<Located | null> {
    if (selector.ref) {
      const hit = findInSnapshot(this.lastSnapshot, selector);
      if (!hit) {
        throw new Error(`${selector.ref} is not in the latest snapshot. Call phone_snapshot again, then retry.`);
      }
      return { label: hit.label, center: hit.center, source: 'snapshot' };
    }
    let uiError: unknown = null;
    let sparse = true;
    try {
      const nodes = await this.driver.dumpUi();
      const current = buildSnapshot(nodes, { includeAll: true, limit: MATCH_LIMIT });
      const hit = findInSnapshot(current, selector);
      if (hit) return { label: hit.label, center: hit.center, source: 'ui' };
      sparse = buildSnapshot(nodes).length < SPARSE_TREE;
    } catch (error) {
      uiError = error;
    }
    if (!selector.text || !sparse) {
      if (uiError) throw uiError;
      return null;
    }
    // Games, Flutter/Unity canvases and WebViews often hide text from the
    // accessibility tree; read the pixels instead.
    let boxes: OcrBox[];
    try {
      boxes = await this.driver.ocrScreen();
    } catch (ocrError) {
      // Both channels failing usually means the phone went away: say so.
      if (uiError) throw uiError;
      // An unread screen must never count as "element absent".
      throw new Error(`The UI tree is nearly empty and OCR failed: ${messageOf(ocrError)}`);
    }
    const box = findInOcr(boxes, selector);
    return box ? { label: box.text, center: box.center, source: 'ocr' } : null;
  }

  private async requireElement(selector: Selector): Promise<Located> {
    const found = await this.locate(selector);
    if (found) return found;
    throw new Error(`No element matches ${describeSelector(selector)}.${await this.visibleHint()}`);
  }

  private async visibleHint(): Promise<string> {
    try {
      const entries = buildSnapshot(await this.driver.dumpUi());
      if (entries.length === 0) return ' The UI tree is empty; try phone_snapshot with ocr.';
      const lines = formatSnapshot(entries).split('\n');
      const more = lines.length > ERROR_PREVIEW_LINES ? `\n… ${lines.length - ERROR_PREVIEW_LINES} more` : '';
      return `\nVisible elements:\n${lines.slice(0, ERROR_PREVIEW_LINES).join('\n')}${more}`;
    } catch {
      return '';
    }
  }

  private async screenSignature(target: Located): Promise<string> {
    // Ref lifetimes and selector type must not change the duplicate-submission key.
    const entries = target.source === 'ocr' || (target.source === 'snapshot' &&
      this.lastSnapshot.some(entry => entry.role === 'OcrText'))
      ? (await this.driver.ocrScreen()).map(box => ({ label: box.text, center: box.center }))
      : buildSnapshot(await this.driver.dumpUi(), { includeAll: true, limit: 20 });
    return entries.slice(0, 20)
      .map(entry => `${entry.label}@${entry.center.x.toFixed(2)},${entry.center.y.toFixed(2)}`)
      .join('|') || `${target.label}@${target.center.x.toFixed(2)},${target.center.y.toFixed(2)}`;
  }

  async tapOn(selector: Selector, safety?: ActionSafetyOptions): Promise<Located> {
    const target = await this.requireElement(selector);
    const fingerprint = classifyActionRisk(target.label, safety?.goal ?? selector.text ?? target.label) === 'irreversible_submit'
      ? await this.screenSignature(target) : '';
    const decision = this.safetyGuard.evaluate({
      label: target.label,
      goal: safety?.goal ?? selector.text ?? target.label,
      mode: safety?.safetyMode ?? this.defaultSafetyMode,
      allowDestructive: safety?.allowDestructive,
      confirmMoney: safety?.confirmMoney,
      screenFingerprint: fingerprint,
    });
    if (!decision.allowed) {
      throw new Error(decision.message ?? `Action "${target.label}" blocked by safety guard.`);
    }
    await this.driver.tap(target.center.x, target.center.y);
    this.safetyGuard.recordExecuted({
      label: target.label,
      category: decision.category,
      screenFingerprint: fingerprint,
    });
    this.invalidateRefs();
    return target;
  }

  async longPressOn(selector: Selector, safety?: ActionSafetyOptions): Promise<Located> {
    const target = await this.requireElement(selector);
    const fingerprint = classifyActionRisk(target.label, safety?.goal ?? selector.text ?? target.label) === 'irreversible_submit'
      ? await this.screenSignature(target) : '';
    const decision = this.safetyGuard.evaluate({
      label: target.label,
      goal: safety?.goal ?? selector.text ?? target.label,
      mode: safety?.safetyMode ?? this.defaultSafetyMode,
      allowDestructive: safety?.allowDestructive,
      confirmMoney: safety?.confirmMoney,
      screenFingerprint: fingerprint,
    });
    if (!decision.allowed) {
      throw new Error(decision.message ?? `Action "${target.label}" blocked by safety guard.`);
    }
    await this.driver.longPress(target.center.x, target.center.y);
    this.safetyGuard.recordExecuted({
      label: target.label,
      category: decision.category,
      screenFingerprint: fingerprint,
    });
    this.invalidateRefs();
    return target;
  }

  async waitFor(
    selector: Selector,
    options: { gone?: boolean; timeoutMs?: number } = {},
  ): Promise<{ visible: boolean; attempts: number; elapsedMs: number; element?: Located }> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const started = this.now();
    let attempts = 0;
    for (;;) {
      attempts += 1;
      const found = await this.locate(selector);
      const elapsedMs = this.now() - started;
      if (options.gone ? !found : found) {
        return { visible: Boolean(found), attempts, elapsedMs, ...(found ? { element: found } : {}) };
      }
      if (elapsedMs >= timeoutMs) {
        const what = options.gone ? 'to disappear' : 'to appear';
        throw new Error(`Timed out waiting for ${describeSelector(selector)} ${what} after ${timeoutMs} ms.`);
      }
      await this.driver.sleep(this.pollIntervalMs);
    }
  }

  async swipe(direction: Direction): Promise<void> {
    const { from, to } = swipeVector(direction);
    await this.driver.swipe(from.x, from.y, to.x, to.y, SWIPE_MS);
    this.invalidateRefs();
  }

  /** Scroll content in `direction` until the element shows up. */
  async scrollUntilVisible(
    selector: Selector,
    options: { direction?: Direction; maxSwipes?: number } = {},
  ): Promise<{ swipes: number; element: Located }> {
    const direction = options.direction ?? 'down';
    const maxSwipes = options.maxSwipes ?? DEFAULT_MAX_SWIPES;
    for (let swipes = 0; ; swipes += 1) {
      const found = await this.locate(selector);
      if (found) return { swipes, element: found };
      if (swipes >= maxSwipes) {
        throw new Error(`${describeSelector(selector)} was not found after ${maxSwipes} swipes ${direction}.`);
      }
      // Scrolling content down means dragging the finger up.
      await this.swipe(OPPOSITE[direction]);
      await this.driver.sleep(this.settleMs);
    }
  }

  private async settle(): Promise<void> {
    this.invalidateRefs();
    await this.driver.sleep(this.settleMs);
  }

  private async runStep(
    step: FlowStep,
    screenshots: string[],
    safety?: ActionSafetyOptions,
  ): Promise<string | undefined> {
    switch (step.kind) {
      case 'launchApp':
        await this.driver.openApp(step.packageName);
        await this.settle();
        return step.packageName;
      case 'openUrl':
        await this.driver.openUrl(step.url);
        await this.settle();
        return step.url;
      case 'tapOn': {
        const hit = await this.tapOn(step.selector, safety);
        await this.settle();
        return `${hit.label} (${hit.source})`;
      }
      case 'longPressOn': {
        const hit = await this.longPressOn(step.selector, safety);
        await this.settle();
        return `${hit.label} (${hit.source})`;
      }
      case 'inputText':
        await this.driver.typeText(step.text);
        this.invalidateRefs();
        return `${step.text.length} characters`;
      case 'pressKey':
        await this.driver.press(step.key);
        await this.settle();
        return step.key;
      case 'swipe':
        if ('direction' in step) await this.swipe(step.direction);
        else await this.driver.swipe(step.from.x, step.from.y, step.to.x, step.to.y, SWIPE_MS);
        await this.settle();
        return 'direction' in step ? step.direction : 'custom';
      case 'scrollUntilVisible': {
        const result = await this.scrollUntilVisible(step.selector, step);
        return `found after ${result.swipes} swipes`;
      }
      case 'assertVisible': {
        const hit = await this.requireElement(step.selector);
        return `${hit.label} (${hit.source})`;
      }
      case 'assertNotVisible': {
        const hit = await this.locate(step.selector);
        if (hit) throw new Error(`${describeSelector(step.selector)} is visible ("${hit.label}").`);
        return 'not visible';
      }
      case 'waitFor': {
        const result = await this.waitFor(step.selector, { timeoutMs: step.timeoutMs });
        return `visible after ${result.elapsedMs} ms`;
      }
      case 'wait':
        await this.driver.sleep(step.ms);
        return `${step.ms} ms`;
      case 'screenshot': {
        const shot = await this.driver.screenshot(step.label);
        screenshots.push(shot.id);
        return shot.id;
      }
    }
  }

  async runFlow(steps: readonly FlowStep[], safety?: ActionSafetyOptions): Promise<FlowReport> {
    this.safetyGuard.reset();
    const started = this.now();
    const results: StepResult[] = [];
    const screenshots: string[] = [];
    for (const [index, step] of steps.entries()) {
      const stepStart = this.now();
      if (stepStart - started > this.flowDeadlineMs) {
        results.push({
          index,
          command: step.kind,
          status: 'failed',
          durationMs: 0,
          error: `Flow deadline of ${this.flowDeadlineMs} ms exceeded; remaining steps were not run.`,
        });
        return this.failureReport(started, results, screenshots);
      }
      try {
        const detail = await this.runStep(step, screenshots, safety);
        results.push({ index, command: step.kind, status: 'passed', durationMs: this.now() - stepStart, detail });
      } catch (error) {
        const failed: StepResult = {
          index,
          command: step.kind,
          status: step.optional ? 'skipped' : 'failed',
          durationMs: this.now() - stepStart,
          error: messageOf(error),
        };
        results.push(failed);
        if (!step.optional) return this.failureReport(started, results, screenshots);
      }
    }
    return { passed: true, durationMs: this.now() - started, steps: results, screenshots };
  }

  private async failureReport(started: number, steps: StepResult[], screenshots: string[]): Promise<FlowReport> {
    const snapshot = await this.snapshot().catch(() => null);
    const shot = await this.driver.screenshot('Flow failure').catch(() => null);
    return {
      passed: false,
      durationMs: this.now() - started,
      steps,
      screenshots,
      ...(snapshot ? { failureSnapshot: snapshot.text } : {}),
      ...(shot ? { failureScreenshotId: shot.id } : {}),
    };
  }
}
