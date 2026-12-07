/**
 * Keyboard and message vocabulary for the live scrcpy mirror. Shared by the
 * renderer (which reads DOM events) and the main process (which validates and
 * injects them), so both sides agree on Android key codes.
 */

export const ANDROID_KEY = {
  HOME: 3,
  BACK: 4,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  TAB: 61,
  SPACE: 62,
  ENTER: 66,
  DEL: 67,
  PAGE_UP: 92,
  PAGE_DOWN: 93,
  ESCAPE: 111,
  FORWARD_DEL: 112,
  MOVE_HOME: 122,
  MOVE_END: 123,
  APP_SWITCH: 187,
} as const;

/** Highest Android keycode we accept (KEYCODE_* constants end below 400). */
export const MAX_ANDROID_KEYCODE = 400;

const KEYCODE_A = 29;
const KEYCODE_0 = 7;

const NAMED_KEYS: Record<string, number> = {
  Enter: ANDROID_KEY.ENTER,
  NumpadEnter: ANDROID_KEY.ENTER,
  Backspace: ANDROID_KEY.DEL,
  Delete: ANDROID_KEY.FORWARD_DEL,
  Tab: ANDROID_KEY.TAB,
  Escape: ANDROID_KEY.ESCAPE,
  ArrowUp: ANDROID_KEY.DPAD_UP,
  ArrowDown: ANDROID_KEY.DPAD_DOWN,
  ArrowLeft: ANDROID_KEY.DPAD_LEFT,
  ArrowRight: ANDROID_KEY.DPAD_RIGHT,
  Home: ANDROID_KEY.MOVE_HOME,
  End: ANDROID_KEY.MOVE_END,
  PageUp: ANDROID_KEY.PAGE_UP,
  PageDown: ANDROID_KEY.PAGE_DOWN,
  Space: ANDROID_KEY.SPACE,
};

/** Android keycode for a DOM `KeyboardEvent.code`, or null to type it as text. */
export function androidKeyFor(code: string): number | null {
  if (code in NAMED_KEYS) return NAMED_KEYS[code];
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return KEYCODE_A + (letter[1].charCodeAt(0) - 65);
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return KEYCODE_0 + Number(digit[1]);
  return null;
}

const META_SHIFT_ON = 0x1;
const META_ALT_ON = 0x2;
const META_CTRL_ON = 0x1000;

/** Android meta state. Mac Cmd maps to Ctrl so the usual shortcuts work on the phone. */
export function metaStateFor(mods: { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean }): number {
  return (
    (mods.shift ? META_SHIFT_ON : 0) |
    (mods.alt ? META_ALT_ON : 0) |
    (mods.ctrl || mods.meta ? META_CTRL_ON : 0)
  );
}

export type MirrorMode = 'phone' | 'desktop';
export type MirrorNavKey = 'back' | 'home' | 'recents' | 'power' | 'volume_up' | 'volume_down';

export const NAV_KEYCODES: Record<MirrorNavKey, number> = {
  back: ANDROID_KEY.BACK,
  home: ANDROID_KEY.HOME,
  recents: ANDROID_KEY.APP_SWITCH,
  power: ANDROID_KEY.POWER,
  volume_up: ANDROID_KEY.VOLUME_UP,
  volume_down: ANDROID_KEY.VOLUME_DOWN,
};

interface VideoSize {
  videoWidth: number;
  videoHeight: number;
}

/** Messages the renderer sends to drive the mirrored display. Coordinates are 0..1. */
export type MirrorInput =
  | ({ type: 'pointer'; action: 'down' | 'move' | 'up' | 'hover'; x: number; y: number; buttons: number } & VideoSize)
  | ({ type: 'scroll'; x: number; y: number; dx: number; dy: number } & VideoSize)
  | { type: 'key'; action: 'down' | 'up'; keyCode: number; metaState: number; repeat: number }
  | { type: 'text'; text: string }
  | { type: 'nav'; key: MirrorNavKey }
  | { type: 'paste' };

export interface MirrorVideoPacket {
  type: 'configuration' | 'data';
  data: Uint8Array;
  keyframe?: boolean;
  /** Presentation time as a decimal string; BigInt does not cross every IPC path. */
  pts?: string;
}

export type MirrorEvent =
  | { kind: 'status'; status: 'starting' | 'live' | 'stopped' | 'error'; mode: MirrorMode; message?: string; codec?: number }
  | { kind: 'video'; packet: MirrorVideoPacket };
