import { MAX_ANDROID_KEYCODE, NAV_KEYCODES, type MirrorInput, type MirrorNavKey } from '../../shared/mirror-keys';

/** Validation for input coming from the renderer before it reaches the phone. */

const MAX_TEXT = 4_000;
const MAX_VIDEO_SIDE = 8_192;
const MAX_SCROLL = 16;
const POINTER_ACTIONS = new Set(['down', 'move', 'up', 'hover']);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Mirror input must be an object.');
  }
  return value as Record<string, unknown>;
}

function unit(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${field} must be between 0 and 1.`);
  }
  return value;
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function videoSize(raw: Record<string, unknown>): { videoWidth: number; videoHeight: number } {
  if (
    typeof raw.videoWidth !== 'number' ||
    typeof raw.videoHeight !== 'number' ||
    !Number.isInteger(raw.videoWidth) ||
    !Number.isInteger(raw.videoHeight) ||
    raw.videoWidth < 1 ||
    raw.videoHeight < 1 ||
    raw.videoWidth > MAX_VIDEO_SIDE ||
    raw.videoHeight > MAX_VIDEO_SIDE
  ) {
    throw new Error('videoWidth and videoHeight must describe the decoded video.');
  }
  return { videoWidth: raw.videoWidth, videoHeight: raw.videoHeight };
}

function scrollDelta(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${field} must be a number.`);
  return Math.max(-MAX_SCROLL, Math.min(MAX_SCROLL, value));
}

export function parseMirrorInput(input: unknown): MirrorInput {
  const raw = record(input);
  switch (raw.type) {
    case 'pointer': {
      if (typeof raw.action !== 'string' || !POINTER_ACTIONS.has(raw.action)) {
        throw new Error('pointer action must be down, move, up or hover.');
      }
      return {
        type: 'pointer',
        action: raw.action as 'down' | 'move' | 'up' | 'hover',
        x: unit(raw.x, 'x'),
        y: unit(raw.y, 'y'),
        buttons: integer(raw.buttons, 'buttons', 0, 7),
        ...videoSize(raw),
      };
    }
    case 'scroll':
      return {
        type: 'scroll',
        x: unit(raw.x, 'x'),
        y: unit(raw.y, 'y'),
        dx: scrollDelta(raw.dx, 'dx'),
        dy: scrollDelta(raw.dy, 'dy'),
        ...videoSize(raw),
      };
    case 'key': {
      if (raw.action !== 'down' && raw.action !== 'up') throw new Error('key action must be down or up.');
      return {
        type: 'key',
        action: raw.action,
        keyCode: integer(raw.keyCode, 'keyCode', 1, MAX_ANDROID_KEYCODE),
        metaState: integer(raw.metaState, 'metaState', 0, 0x7fffffff),
        repeat: integer(raw.repeat, 'repeat', 0, 1_000),
      };
    }
    case 'text': {
      if (typeof raw.text !== 'string' || raw.text.length === 0 || raw.text.length > MAX_TEXT) {
        throw new Error(`text must be 1 to ${MAX_TEXT} characters.`);
      }
      return { type: 'text', text: raw.text };
    }
    case 'nav': {
      if (typeof raw.key !== 'string' || !(raw.key in NAV_KEYCODES)) {
        throw new Error(`nav key must be one of ${Object.keys(NAV_KEYCODES).join(', ')}.`);
      }
      return { type: 'nav', key: raw.key as MirrorNavKey };
    }
    case 'paste':
      return { type: 'paste' };
    default:
      throw new Error('Unknown mirror input type.');
  }
}
