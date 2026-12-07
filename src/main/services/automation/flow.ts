import type { KeyAction } from '../../../shared/types';
import { normalizeSelector, type Selector } from './selectors';

/**
 * Maestro-style flows expressed as JSON: a list of single-command steps that
 * run in order on the active phone. Everything is validated up front so a
 * flow either starts cleanly or is rejected before touching the device.
 */

export const MAX_FLOW_STEPS = 60;
export const MAX_WAIT_MS = 30_000;
export const MAX_TIMEOUT_MS = 60_000;
export const DEFAULT_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_SWIPES = 8;
const MAX_SWIPES = 30;
const MAX_TEXT = 500;

export const FLOW_KEYS: readonly KeyAction[] = ['home', 'back', 'recents', 'power', 'wake', 'volume_up', 'volume_down'];
export const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
const SAFE_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,30}$/;
// android-app: is parsed as an intent URI and can start arbitrary components.
const BLOCKED_SCHEMES = new Set(['javascript', 'file', 'content', 'data', 'intent', 'android-app']);

export type Direction = 'up' | 'down' | 'left' | 'right';
const DIRECTIONS: readonly Direction[] = ['up', 'down', 'left', 'right'];

export interface Point {
  x: number;
  y: number;
}

interface Base {
  optional: boolean;
}

export type FlowStep = Base &
  (
    | { kind: 'launchApp'; packageName: string }
    | { kind: 'openUrl'; url: string }
    | { kind: 'tapOn'; selector: Selector }
    | { kind: 'longPressOn'; selector: Selector }
    | { kind: 'inputText'; text: string }
    | { kind: 'pressKey'; key: KeyAction }
    | { kind: 'swipe'; direction: Direction }
    | { kind: 'swipe'; from: Point; to: Point }
    | { kind: 'scrollUntilVisible'; selector: Selector; direction: Direction; maxSwipes: number }
    | { kind: 'assertVisible'; selector: Selector }
    | { kind: 'assertNotVisible'; selector: Selector }
    | { kind: 'waitFor'; selector: Selector; timeoutMs: number }
    | { kind: 'wait'; ms: number }
    | { kind: 'screenshot'; label: string }
  );

const COMMANDS = [
  'launchApp',
  'openUrl',
  'tapOn',
  'longPressOn',
  'inputText',
  'pressKey',
  'swipe',
  'scrollUntilVisible',
  'assertVisible',
  'assertNotVisible',
  'waitFor',
  'wait',
  'screenshot',
] as const;
type Command = (typeof COMMANDS)[number];
const MODIFIERS: Partial<Record<Command, readonly string[]>> = {
  waitFor: ['timeoutMs'],
  scrollUntilVisible: ['direction', 'maxSwipes'],
};
const ALL_MODIFIERS = new Set(['timeoutMs', 'direction', 'maxSwipes']);

function integerIn(value: unknown, field: string, min: number, max: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function unit(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${field} must be a number between 0 and 1.`);
  }
  return value;
}

function direction(value: unknown, fallback: Direction): Direction {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !DIRECTIONS.includes(value as Direction)) {
    throw new Error(`direction must be one of ${DIRECTIONS.join(', ')}.`);
  }
  return value as Direction;
}

export function validatePackage(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200 || !PACKAGE_RE.test(value)) {
    throw new Error('launchApp needs a valid Android package name such as com.android.settings.');
  }
  return value;
}

export function validateUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2_000) throw new Error('openUrl needs a URL string.');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('openUrl needs an absolute URL or deep link.');
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (!SAFE_SCHEME_RE.test(scheme) || BLOCKED_SCHEMES.has(scheme)) {
    throw new Error(`URL scheme "${scheme}" is not allowed.`);
  }
  return value;
}

export function validateText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT) {
    throw new Error(`inputText needs 1 to ${MAX_TEXT} characters.`);
  }
  return value;
}

export function validateKey(value: unknown): KeyAction {
  if (typeof value !== 'string' || !FLOW_KEYS.includes(value as KeyAction)) {
    throw new Error(`pressKey key must be one of ${FLOW_KEYS.join(', ')}.`);
  }
  return value as KeyAction;
}

function parseSwipe(value: unknown, base: Base): FlowStep {
  if (typeof value === 'string') return { ...base, kind: 'swipe', direction: direction(value, 'up') };
  if (!value || typeof value !== 'object') throw new Error('swipe needs a direction or x1/y1/x2/y2.');
  const raw = value as Record<string, unknown>;
  return {
    ...base,
    kind: 'swipe',
    from: { x: unit(raw.x1, 'x1'), y: unit(raw.y1, 'y1') },
    to: { x: unit(raw.x2, 'x2'), y: unit(raw.y2, 'y2') },
  };
}

function parseStep(raw: Record<string, unknown>, command: Command): FlowStep {
  const base: Base = { optional: raw.optional === true };
  const value = raw[command];
  switch (command) {
    case 'launchApp':
      return { ...base, kind: command, packageName: validatePackage(value) };
    case 'openUrl':
      return { ...base, kind: command, url: validateUrl(value) };
    case 'tapOn':
    case 'longPressOn':
    case 'assertVisible':
    case 'assertNotVisible':
      return { ...base, kind: command, selector: normalizeSelector(value) };
    case 'inputText':
      return { ...base, kind: command, text: validateText(value) };
    case 'pressKey':
      return { ...base, kind: command, key: validateKey(value) };
    case 'swipe':
      return parseSwipe(value, base);
    case 'scrollUntilVisible':
      return {
        ...base,
        kind: command,
        selector: normalizeSelector(value),
        direction: direction(raw.direction, 'down'),
        maxSwipes: integerIn(raw.maxSwipes, 'maxSwipes', 1, MAX_SWIPES, DEFAULT_MAX_SWIPES),
      };
    case 'waitFor':
      return {
        ...base,
        kind: command,
        selector: normalizeSelector(value),
        timeoutMs: integerIn(raw.timeoutMs, 'timeoutMs', 100, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
      };
    case 'wait':
      return { ...base, kind: command, ms: integerIn(value, 'wait', 0, MAX_WAIT_MS) };
    case 'screenshot':
      return {
        ...base,
        kind: command,
        label: typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : 'Flow screenshot',
      };
  }
}

export function parseFlow(input: unknown): FlowStep[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error('A flow needs at least one step.');
  if (input.length > MAX_FLOW_STEPS) throw new Error(`A flow can have at most ${MAX_FLOW_STEPS} steps.`);
  return input.map((item, i) => {
    const label = `Step ${i + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${label} must be an object.`);
    const raw = item as Record<string, unknown>;
    const keys = Object.keys(raw).filter((key) => key !== 'optional');
    const commands = keys.filter((key) => COMMANDS.includes(key as Command)) as Command[];
    const unknown = keys.filter((key) => !COMMANDS.includes(key as Command) && !ALL_MODIFIERS.has(key));
    if (unknown.length) throw new Error(`${label}: unknown command ${unknown.join(', ')}.`);
    if (commands.length !== 1) throw new Error(`${label} must contain exactly one command (${COMMANDS.join(', ')}).`);
    const command = commands[0];
    const allowed = MODIFIERS[command] ?? [];
    const stray = keys.filter((key) => key !== command && !allowed.includes(key));
    if (stray.length) throw new Error(`${label}: ${stray.join(', ')} is not valid for ${command}.`);
    try {
      return parseStep(raw, command);
    } catch (error) {
      throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
