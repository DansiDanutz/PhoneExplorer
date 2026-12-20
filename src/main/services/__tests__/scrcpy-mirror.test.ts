import { describe, expect, it, vi } from 'vitest';
import { DESKTOP_DISPLAY, ScrcpyMirror, type MirrorSink } from '../scrcpy-mirror';

function sink(): MirrorSink {
  return { onStatus: vi.fn(), onVideo: vi.fn(), onClipboard: vi.fn(), onLog: vi.fn() };
}

describe('ScrcpyMirror lifecycle', () => {
  it('starts idle in phone mode', () => {
    const mirror = new ScrcpyMirror(sink());
    expect(mirror.active).toBe(false);
    expect(mirror.mode).toBe('phone');
    expect(mirror.serial).toBeNull();
    expect(DESKTOP_DISPLAY).toBe('1920x1080/200');
  });

  it('rejects input before a session starts', async () => {
    const mirror = new ScrcpyMirror(sink());
    await expect(mirror.send({ type: 'nav', key: 'back' })).rejects.toThrow(/not running/i);
    await expect(mirror.pasteText('hello')).rejects.toThrow(/not running/i);
  });

  it('stop() is idempotent and silent when nothing is running', async () => {
    const events = sink();
    const mirror = new ScrcpyMirror(events);
    await mirror.stop();
    await mirror.stop();
    expect(events.onStatus).not.toHaveBeenCalled();
  });

  it('reports an error and returns to idle when the server jar is missing', async () => {
    const events = sink();
    const mirror = new ScrcpyMirror(events);
    await expect(
      mirror.start({ serial: 'X', mode: 'phone', serverPath: '/nonexistent/scrcpy-server.jar' }),
    ).rejects.toThrow();
    expect(mirror.active).toBe(false);
    expect(events.onStatus).toHaveBeenCalledWith('starting');
    expect(events.onStatus).toHaveBeenCalledWith('error', expect.any(String));
  });

  it('uses the current encoded size for automation, including rotation', async () => {
    const mirror = new ScrcpyMirror(sink());
    const injectTouch = vi.fn(async () => undefined);
    const video = { width: 864, height: 1920 };
    Object.assign(mirror, { writer: { injectTouch }, video });
    await mirror.tapNormalized(1, 1, 1080, 2400);
    expect(injectTouch).toHaveBeenCalledWith(expect.objectContaining({
      videoWidth: 864, videoHeight: 1920, pointerX: 863, pointerY: 1919,
    }));
    Object.assign(video, { width: 1920, height: 864 });
    await mirror.swipeNormalized(0, 0, 1, 1, 32, 2400, 1080);
    expect(injectTouch).toHaveBeenLastCalledWith(expect.objectContaining({
      videoWidth: 1920, videoHeight: 864, pointerX: 1919, pointerY: 863,
    }));
  });
});
