import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ScrcpyMediaStreamPacket, ScrcpyVideoCodecId } from '@yume-chan/scrcpy';
import {
  BitmapVideoFrameRenderer,
  WebCodecsVideoDecoder,
  WebGLVideoFrameRenderer,
  type VideoFrameRenderer,
} from '@yume-chan/scrcpy-decoder-webcodecs';
import type { MirrorMode, MirrorVideoPacket } from '@shared/mirror-keys';

export type MirrorStatus = 'starting' | 'live' | 'stopped' | 'error';

export interface MirrorStream {
  status: MirrorStatus;
  error: string | null;
  /** Decoded video size; input coordinates are scaled to it. */
  size: { width: number; height: number } | null;
  fps: number;
  canvas: HTMLCanvasElement | null;
}

function createRenderer(): VideoFrameRenderer & { canvas: HTMLCanvasElement | OffscreenCanvas } {
  // WebGL keeps decoding and drawing on the GPU; Bitmap is the fallback.
  return WebGLVideoFrameRenderer.isSupported ? new WebGLVideoFrameRenderer() : new BitmapVideoFrameRenderer();
}

function toPacket(packet: MirrorVideoPacket): ScrcpyMediaStreamPacket {
  if (packet.type === 'configuration') return { type: 'configuration', data: packet.data };
  return {
    type: 'data',
    data: packet.data,
    keyframe: packet.keyframe,
    pts: packet.pts !== undefined ? BigInt(packet.pts) : undefined,
  } as ScrcpyMediaStreamPacket;
}

/**
 * Start the scrcpy mirror in `mode`, decode its H.264 stream with WebCodecs
 * and render it into a canvas that the caller mounts into `hostRef`.
 */
export function useMirrorStream(mode: MirrorMode, hostRef: RefObject<HTMLDivElement | null>): MirrorStream {
  const [status, setStatus] = useState<MirrorStatus>('starting');
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [fps, setFps] = useState(0);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const framesRef = useRef(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const renderer = createRenderer();
    const element = renderer.canvas as HTMLCanvasElement;
    element.className = 'mirror-canvas';
    host.appendChild(element);
    setCanvas(element);

    let controller: ReadableStreamDefaultController<ScrcpyMediaStreamPacket> | null = null;
    let decoder: WebCodecsVideoDecoder | null = null;
    let disposed = false;

    const startDecoder = (codec: number): void => {
      if (decoder) return;
      decoder = new WebCodecsVideoDecoder({ codec: codec as ScrcpyVideoCodecId, renderer });
      decoder.sizeChanged(({ width, height }) => setSize({ width, height }));
      const stream = new ReadableStream<ScrcpyMediaStreamPacket>({
        start(c) {
          controller = c;
        },
      });
      void stream.pipeTo(decoder.writable as unknown as WritableStream<ScrcpyMediaStreamPacket>).catch((reason: unknown) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      });
    };

    const unsubscribe = window.phone.onMirror((event) => {
      if (event.kind === 'video') {
        if (event.packet.type === 'data') framesRef.current += 1;
        controller?.enqueue(toPacket(event.packet));
        return;
      }
      setStatus(event.status);
      if (event.status === 'live' && event.codec !== undefined) startDecoder(event.codec);
      if (event.status === 'error') setError(event.message ?? 'The mirror failed to start.');
    });

    const meter = window.setInterval(() => {
      setFps(framesRef.current);
      framesRef.current = 0;
    }, 1000);

    setStatus('starting');
    setError(null);
    window.phone.mirrorStart(mode).catch((reason: unknown) => {
      if (disposed) return;
      setStatus('error');
      setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(reason));
    });

    return () => {
      disposed = true;
      unsubscribe();
      window.clearInterval(meter);
      try {
        controller?.close();
      } catch {
        // Already closed by the decoder.
      }
      decoder?.dispose();
      element.remove();
      setCanvas(null);
      void window.phone.mirrorStop();
    };
  }, [mode, hostRef]);

  return { status, error, size, fps, canvas };
}
