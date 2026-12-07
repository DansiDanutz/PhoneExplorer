import { describe, expect, it } from 'vitest';
import { ANDROID_KEY, androidKeyFor, metaStateFor } from '../../../shared/mirror-keys';
import { parseMirrorInput } from '../mirror-input';

describe('androidKeyFor', () => {
  it('maps editing and navigation keys', () => {
    expect(androidKeyFor('Enter')).toBe(ANDROID_KEY.ENTER);
    expect(androidKeyFor('Backspace')).toBe(ANDROID_KEY.DEL);
    expect(androidKeyFor('Delete')).toBe(ANDROID_KEY.FORWARD_DEL);
    expect(androidKeyFor('ArrowLeft')).toBe(ANDROID_KEY.DPAD_LEFT);
    expect(androidKeyFor('Escape')).toBe(ANDROID_KEY.ESCAPE);
    expect(androidKeyFor('Tab')).toBe(ANDROID_KEY.TAB);
  });

  it('maps letters and digits by physical key for shortcuts', () => {
    expect(androidKeyFor('KeyA')).toBe(29);
    expect(androidKeyFor('KeyZ')).toBe(54);
    expect(androidKeyFor('Digit0')).toBe(7);
    expect(androidKeyFor('Digit9')).toBe(16);
  });

  it('returns null for keys that should be typed as text', () => {
    expect(androidKeyFor('Semicolon')).toBeNull();
    expect(androidKeyFor('Unidentified')).toBeNull();
  });
});

describe('metaStateFor', () => {
  it('turns Mac Cmd into Android Ctrl so Cmd+C copies on the phone', () => {
    expect(metaStateFor({ shift: false, alt: false, ctrl: false, meta: true })).toBe(0x1000);
  });

  it('combines modifiers', () => {
    expect(metaStateFor({ shift: true, alt: true, ctrl: true, meta: false })).toBe(0x1 | 0x2 | 0x1000);
    expect(metaStateFor({ shift: false, alt: false, ctrl: false, meta: false })).toBe(0);
  });
});

describe('parseMirrorInput', () => {
  const size = { videoWidth: 1080, videoHeight: 2340 };

  it('accepts a mouse event with normalized coordinates', () => {
    expect(parseMirrorInput({ type: 'pointer', action: 'down', x: 0.5, y: 0.25, buttons: 1, ...size })).toEqual({
      type: 'pointer',
      action: 'down',
      x: 0.5,
      y: 0.25,
      buttons: 1,
      ...size,
    });
  });

  it('rejects out-of-range coordinates and unknown actions', () => {
    expect(() => parseMirrorInput({ type: 'pointer', action: 'down', x: 2, y: 0, buttons: 1, ...size })).toThrow(/x/);
    expect(() => parseMirrorInput({ type: 'pointer', action: 'drag', x: 0, y: 0, buttons: 1, ...size })).toThrow(
      /action/,
    );
  });

  it('rejects an implausible video size', () => {
    expect(() =>
      parseMirrorInput({ type: 'pointer', action: 'move', x: 0, y: 0, buttons: 0, videoWidth: 0, videoHeight: 10 }),
    ).toThrow(/video/);
  });

  it('bounds scroll deltas', () => {
    const parsed = parseMirrorInput({ type: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: 900, ...size });
    expect(parsed).toMatchObject({ type: 'scroll', dy: 16 });
  });

  it('accepts text and caps its length', () => {
    expect(parseMirrorInput({ type: 'text', text: 'Bună ziua, ș ț ă' })).toEqual({ type: 'text', text: 'Bună ziua, ș ț ă' });
    expect(() => parseMirrorInput({ type: 'text', text: '' })).toThrow(/text/);
    expect(() => parseMirrorInput({ type: 'text', text: 'x'.repeat(5000) })).toThrow(/text/);
  });

  it('accepts key events with an Android keycode', () => {
    expect(parseMirrorInput({ type: 'key', action: 'down', keyCode: 66, metaState: 0, repeat: 0 })).toMatchObject({
      type: 'key',
      keyCode: 66,
    });
    expect(() => parseMirrorInput({ type: 'key', action: 'down', keyCode: 9999, metaState: 0, repeat: 0 })).toThrow(
      /keyCode/,
    );
  });

  it('accepts navigation buttons and paste', () => {
    expect(parseMirrorInput({ type: 'nav', key: 'back' })).toEqual({ type: 'nav', key: 'back' });
    expect(() => parseMirrorInput({ type: 'nav', key: 'reboot' })).toThrow(/key/);
    expect(parseMirrorInput({ type: 'paste' })).toEqual({ type: 'paste' });
  });

  it('rejects unknown message types', () => {
    expect(() => parseMirrorInput({ type: 'shell', cmd: 'reboot' })).toThrow(/type/);
    expect(() => parseMirrorInput(null)).toThrow(/object/);
  });
});
