import type { SafetyMode } from '../shared/types';
import { BridgeRequestError } from './bridge-errors';
import type { DeviceManager } from './services/manager';
import {
  DEFAULT_MAX_SWIPES,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  parseFlow,
  validateText,
  validateUrl,
  type Direction,
} from './services/automation/flow';
import { PhoneAutomation, type AutomationDriver } from './services/automation/runner';
import { normalizeSelector } from './services/automation/selectors';

/**
 * Bridge endpoints for agent-style automation: element snapshots with refs,
 * selector taps, waits, assertions, scrolling, deep links and JSON flows.
 * Calls are serialized so two agents cannot interleave gestures on one phone.
 */

const DIRECTIONS = new Set<Direction>(['up', 'down', 'left', 'right']);
const VIEW_DEFAULT_WIDTH = 540;
const VIEW_MIN_WIDTH = 240;
const VIEW_MAX_WIDTH = 1080;
const MAX_OCR_BOXES = 150;
/** Calls waiting behind the running one; more means an agent is looping. */
const MAX_PENDING = 4;
const TYPE_SETTLE_MS = 400;

export const AUTOMATION_PATHS = new Set([
  '/v1/snapshot',
  '/v1/tap-on',
  '/v1/long-press',
  '/v1/type',
  '/v1/wait-for',
  '/v1/assert',
  '/v1/scroll-until-visible',
  '/v1/open-url',
  '/v1/flow',
  '/v1/view',
]);

function driverFor(manager: DeviceManager): AutomationDriver {
  // Resolve automationInput dynamically so deviceId switches route immediately.
  return {
    dumpUi: () => manager.dumpAndroidUi(),
    ocrScreen: () => manager.ocrCurrentScreen(),
    tap: (x, y) => manager.automationInput().tap(x, y),
    longPress: (x, y) => manager.automationInput().longPress(x, y),
    swipe: (x1, y1, x2, y2, ms) => manager.automationInput().swipe(x1, y1, x2, y2, ms),
    press: (key) => manager.automationInput().press(key),
    typeText: (text) => manager.automationInput().typeText(text),
    openApp: (pkg) => manager.automationInput().openApp(pkg),
    openUrl: (url) => manager.openUrlOnPhone(url),
    screenshot: async (label) => {
      const shot = await manager.capturePhoneScreen({
        label,
        caption: 'Captured by an MCP flow.',
        group: 'mcp',
        quiet: true,
      });
      return { id: shot.id };
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

function bool(value: unknown): boolean {
  return value === true;
}

function boundedInt(value: unknown, field: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BridgeRequestError(`${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function unit(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new BridgeRequestError(`${field} must be a number between 0 and 1.`);
  }
  return value;
}

function safetyOptions(input: Record<string, unknown>, fallbackMode: SafetyMode) {
  const rawMode = input.safetyMode;
  const safetyMode: SafetyMode =
    rawMode === 'ask' || rawMode === 'auto' || rawMode === 'always' ? rawMode : fallbackMode;
  return {
    safetyMode,
    allowDestructive: bool(input.allowDestructive),
    confirmMoney: bool(input.confirmMoney),
  };
}

function direction(value: unknown): Direction {
  if (value === undefined) return 'down';
  if (typeof value !== 'string' || !DIRECTIONS.has(value as Direction)) {
    throw new BridgeRequestError('direction must be up, down, left or right.');
  }
  return value as Direction;
}

export interface AutomationRoutes {
  beginRun(key: string): void;
  handle(path: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export function createAutomationRoutes(manager: DeviceManager): AutomationRoutes {
  const driver = driverFor(manager);
  const automations = new Map<string, PhoneAutomation>();
  let automation = new PhoneAutomation(driver);
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;

  let refsDevice: string | null = null;

  const requireDevice = (): void => {
    // Refs hold coordinates from one phone's screen; never reuse them on another.
    const key = manager.activeDeviceKey();
    if (!key) throw new BridgeRequestError('No phone is selected.', 409);
    if (key !== refsDevice) {
      automation = automations.get(key) ?? new PhoneAutomation(driver);
      automation.invalidateRefs();
      automations.set(key, automation);
      refsDevice = key;
    }
    const state = manager.getState();
    const device = state.devices.find((item) => item.id === state.activeDeviceId);
    if (!device) throw new BridgeRequestError('No phone is selected. Call phone_status, then phone_select_device.', 409);
    if (!device.capabilities.input) {
      throw new BridgeRequestError(`${device.name} does not accept input: ${device.hint ?? 'check the connection.'}`);
    }
  };

  const run = async (path: string, input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    // Reject malformed or unsafe requests before looking for a phone.
    const flow = path === '/v1/flow' ? parseFlow(input.steps) : null;
    const url = path === '/v1/open-url' ? validateUrl(input.url) : null;
    if (typeof input.deviceId === 'string' && input.deviceId.trim()) {
      await manager.resolveTargetDevice(input.deviceId.trim().slice(0, 200));
    }
    requireDevice();
    switch (path) {
      case '/v1/snapshot': {
        const snap = await automation.snapshot({ includeAll: bool(input.includeAll), ocr: bool(input.ocr) });
        return {
          count: snap.elements.length,
          snapshot: snap.text,
          ...(snap.ocr
            ? {
                ocr: snap.ocr.slice(0, MAX_OCR_BOXES).map((box) => ({
                  text: box.text,
                  center: { x: +box.center.x.toFixed(3), y: +box.center.y.toFixed(3) },
                })),
              }
            : {}),
        };
      }
      case '/v1/tap-on':
        return {
          tapped: await automation.tapOn(
            normalizeSelector(input.selector),
            safetyOptions(input, manager.getState().settings.safetyMode),
          ),
        };
      case '/v1/long-press': {
        if (input.selector !== undefined) {
          return {
            pressed: await automation.longPressOn(
              normalizeSelector(input.selector),
              safetyOptions(input, manager.getState().settings.safetyMode),
            ),
          };
        }
        const x = unit(input.x, 'x');
        const y = unit(input.y, 'y');
        await manager.automationInput().longPress(x, y);
        automation.invalidateRefs();
        return { pressed: { center: { x, y } } };
      }
      case '/v1/type': {
        const value = validateText(input.text);
        if (input.selector !== undefined) {
          await automation.tapOn(normalizeSelector(input.selector));
          // Give the keyboard time to open so the first characters are not lost.
          await new Promise((resolve) => setTimeout(resolve, TYPE_SETTLE_MS));
        }
        await manager.automationInput().typeText(value);
        automation.invalidateRefs();
        return { typed: value.length };
      }
      case '/v1/wait-for':
        return await automation.waitFor(normalizeSelector(input.selector), {
          gone: bool(input.gone),
          timeoutMs: boundedInt(input.timeoutMs, 'timeoutMs', 100, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
        });
      case '/v1/assert': {
        const selector = normalizeSelector(input.selector);
        const expectVisible = input.visible !== false;
        const found = await automation.locate(selector);
        return { passed: Boolean(found) === expectVisible, expectVisible, element: found };
      }
      case '/v1/scroll-until-visible':
        return await automation.scrollUntilVisible(normalizeSelector(input.selector), {
          direction: direction(input.direction),
          maxSwipes: boundedInt(input.maxSwipes, 'maxSwipes', 1, 30, DEFAULT_MAX_SWIPES),
        });
      case '/v1/open-url':
        await manager.openUrlOnPhone(url as string);
        automation.invalidateRefs();
        return { opened: true };
      case '/v1/flow':
        return {
          report: await automation.runFlow(
            flow as NonNullable<typeof flow>,
            safetyOptions(input, manager.getState().settings.safetyMode),
          ),
        };
      case '/v1/view':
        return await manager.viewScreen(
          boundedInt(input.maxWidth, 'maxWidth', VIEW_MIN_WIDTH, VIEW_MAX_WIDTH, VIEW_DEFAULT_WIDTH),
        );
      default:
        throw new BridgeRequestError('Unknown automation endpoint.', 404);
    }
  };

  return {
    beginRun(key) {
      automations.delete(key);
      if (refsDevice === key) refsDevice = null;
    },
    handle(path, input) {
      if (pending > MAX_PENDING) {
        return Promise.reject(
          new BridgeRequestError('The phone is busy with earlier automation calls. Retry shortly.', 409),
        );
      }
      pending += 1;
      const next = queue.then(() => run(path, input)).finally(() => {
        pending -= 1;
      });
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
