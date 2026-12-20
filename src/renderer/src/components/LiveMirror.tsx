import { useEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { androidKeyFor, metaStateFor, type MirrorInput, type MirrorMode } from '@shared/mirror-keys';
import { useMirrorStream } from '../hooks/useMirrorStream';
import { Icon } from '../lib/icons';

interface LiveMirrorProps {
  mode: MirrorMode;
  deviceName: string;
  onClose: () => void;
}

/** Browser wheel pixels per Android scroll notch. */
const WHEEL_PIXELS_PER_NOTCH = 60;
/** Keys that always go to the phone as key codes rather than text. */
const NAMED_KEY = /^(Enter|NumpadEnter|Backspace|Delete|Tab|Escape|Arrow\w+|Home|End|PageUp|PageDown)$/;

function send(input: MirrorInput): void {
  window.phone.mirrorInput(input);
}

/**
 * The live phone screen as a computer would use it: hardware-decoded video,
 * a real mouse (hover and right-click in desktop mode), wheel scrolling and a
 * Mac keyboard including accented text and Cmd shortcuts.
 */
export function LiveMirror({ mode, deviceName, onClose }: LiveMirrorProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const stream = useMirrorStream(mode, hostRef);
  const { captureFrame } = stream;
  const sizeRef = useRef(stream.size);
  sizeRef.current = stream.size;
  const desktop = mode === 'desktop';
  // Desktop mode opens filling the whole window; the phone screen stays in the stage.
  const [filled, setFilled] = useState(desktop);

  // Filling moves the view to <body>, so carry the live canvas into the new host.
  useEffect(() => {
    const host = hostRef.current;
    const canvas = stream.canvas;
    if (host && canvas && canvas.parentElement !== host) host.prepend(canvas);
    keyboardRef.current?.focus({ preventScroll: true });
  }, [filled, stream.canvas]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = stream.canvas;
    if (!host || !canvas) return undefined;
    let pendingMove: MirrorInput | null = null;
    let frame = 0;
    const wheel = { x: 0.5, y: 0.5, dx: 0, dy: 0, timer: 0 };

    /** `clamp` keeps a captured drag on the screen edge instead of dropping it. */
    const locate = (clientX: number, clientY: number, clamp = false): { x: number; y: number } | null => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      const x = (clientX - rect.left) / rect.width;
      const y = (clientY - rect.top) / rect.height;
      if (clamp) return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
      if (x < 0 || y < 0 || x > 1 || y > 1) return null;
      return { x, y };
    };
    const video = (): { videoWidth: number; videoHeight: number } | null =>
      sizeRef.current ? { videoWidth: sizeRef.current.width, videoHeight: sizeRef.current.height } : null;

    const pointer = (event: PointerEvent, action: 'down' | 'move' | 'up' | 'hover'): void => {
      // A drag's moves and its release must always reach the phone, even past
      // the canvas edge, or the phone is left with a finger held down.
      const point = locate(event.clientX, event.clientY, action === 'move' || action === 'up');
      const size = video();
      if (!point || !size) return;
      const message: MirrorInput = { type: 'pointer', action, ...point, buttons: event.buttons & 7, ...size };
      if (action === 'move' || action === 'hover') {
        // Coalesce moves to one per display frame.
        pendingMove = message;
        if (!frame) {
          frame = requestAnimationFrame(() => {
            frame = 0;
            if (pendingMove) send(pendingMove);
            pendingMove = null;
          });
        }
        return;
      }
      if (pendingMove) {
        send(pendingMove);
        pendingMove = null;
      }
      send(message);
    };

    const onDown = (event: PointerEvent): void => {
      keyboardRef.current?.focus({ preventScroll: true });
      if (!desktop && event.button === 2) {
        send({ type: 'nav', key: 'back' });
        return;
      }
      if (event.button === 3 || event.button === 4) {
        send({ type: 'nav', key: event.button === 3 ? 'back' : 'home' });
        return;
      }
      canvas.setPointerCapture(event.pointerId);
      pointer(event, 'down');
    };
    const onMove = (event: PointerEvent): void => {
      if (event.buttons) pointer(event, 'move');
      else if (desktop) pointer(event, 'hover');
    };
    const onUp = (event: PointerEvent): void => {
      if (!desktop && event.button === 2) return;
      pointer(event, 'up');
    };
    const onWheel = (event: WheelEvent): void => {
      const point = locate(event.clientX, event.clientY);
      if (!point) return;
      event.preventDefault();
      wheel.x = point.x;
      wheel.y = point.y;
      wheel.dx += event.deltaX;
      wheel.dy += event.deltaY;
      if (wheel.timer) return;
      wheel.timer = window.setTimeout(() => {
        const size = video();
        const dx = wheel.dx / WHEEL_PIXELS_PER_NOTCH;
        const dy = wheel.dy / WHEEL_PIXELS_PER_NOTCH;
        wheel.dx = 0;
        wheel.dy = 0;
        wheel.timer = 0;
        if (size && (dx || dy)) send({ type: 'scroll', x: wheel.x, y: wheel.y, dx, dy, ...size });
      }, 16);
    };
    const onContext = (event: MouseEvent): void => event.preventDefault();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContext);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(wheel.timer);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
    };
  }, [stream.canvas, desktop]);

  useEffect(() => {
    if (stream.status === 'live') keyboardRef.current?.focus({ preventScroll: true });
  }, [stream.status]);

  useEffect(() => {
    return window.phone.onMirrorCaptureRequest(async (requestId) => {
      try {
        const frame = await captureFrame();
        window.phone.sendMirrorCaptureResponse({
          requestId,
          dataUrl: frame?.dataUrl ?? null,
          width: frame?.width ?? 0,
          height: frame?.height ?? 0,
        });
      } catch (error) {
        window.phone.sendMirrorCaptureResponse({
          requestId,
          dataUrl: null,
          width: 0,
          height: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }, [captureFrame]);

  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>, action: 'down' | 'up'): void => {
    const shortcut = event.metaKey || event.ctrlKey;
    if (action === 'down' && shortcut && event.code === 'KeyV') {
      event.preventDefault();
      send({ type: 'paste' });
      return;
    }
    const keyCode = androidKeyFor(event.code);
    if (keyCode === null) return;
    if (!NAMED_KEY.test(event.code) && !shortcut) return; // typed as text instead
    event.preventDefault();
    send({
      type: 'key',
      action,
      keyCode,
      metaState: metaStateFor({ shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey }),
      repeat: event.repeat ? 1 : 0,
    });
  };

  const flushText = (target: HTMLTextAreaElement): void => {
    const text = target.value;
    target.value = '';
    if (text) send({ type: 'text', text });
  };

  const statusText =
    stream.status === 'error'
      ? stream.error ?? 'The mirror stopped.'
      : stream.status === 'starting'
        ? desktop
          ? 'Creating a 1920×1080 desktop on the phone…'
          : 'Starting the video stream…'
        : stream.status === 'stopped'
          ? 'The mirror stopped.'
          : null;

  const view = (
    <div className={`mirror ${desktop ? 'is-desktop' : 'is-phone'}${filled ? ' is-filled' : ''}`} data-status={stream.status}>
      <div className="mirror-bar">
        <span className={`live-dot ${stream.status === 'live' ? 'is-live' : ''}`} />
        <span className="mono-label">
          {desktop ? 'DESKTOP' : 'LIVE'} · {stream.status === 'live' ? `${stream.fps} FPS` : stream.status.toUpperCase()}
          {stream.size ? ` · ${stream.size.width}×${stream.size.height}` : ''}
        </span>
        <span className="mirror-hint">
          {desktop ? 'Mouse, right-click, wheel and keyboard work like a computer' : 'Click to tap · right-click for Back · type to the phone'}
        </span>
        <button
          type="button"
          className="icon-btn icon-btn-sm"
          onClick={() => setFilled((value) => !value)}
          aria-pressed={filled}
          aria-label={filled ? 'Show the mirror in the stage' : 'Fill the window'}
          title={filled ? 'Show the mirror in the stage' : 'Fill the window'}
        >
          <Icon name={filled ? 'minimize' : 'maximize'} size={15} />
        </button>
        <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="Stop live mirror" title="Stop live mirror">
          <Icon name="x" size={15} />
        </button>
      </div>
      <div className="mirror-host" ref={hostRef} role="application" aria-label={`${deviceName} live ${desktop ? 'desktop' : 'screen'}`}>
        {statusText ? <p className="mirror-status">{statusText}</p> : null}
      </div>
      <textarea
        ref={keyboardRef}
        className="mirror-keyboard"
        aria-label={`Keyboard input for ${deviceName}`}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onKeyDown={(event) => onKey(event, 'down')}
        onKeyUp={(event) => onKey(event, 'up')}
        onInput={(event) => {
          if (!(event.nativeEvent as InputEvent).isComposing) flushText(event.currentTarget);
        }}
        onCompositionEnd={(event) => flushText(event.currentTarget)}
      />
    </div>
  );
  return filled ? createPortal(view, document.body) : view;
}
