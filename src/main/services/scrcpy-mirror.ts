import { promises as fs } from 'node:fs';
import type { AndroidKeyCode, AndroidKeyEventMeta, ScrcpyControlMessageWriter } from '@yume-chan/scrcpy';
import { NAV_KEYCODES, type MirrorInput, type MirrorMode, type MirrorNavKey, type MirrorVideoPacket } from '../../shared/mirror-keys';
import { UhidTouchController } from './uhid-touch';

/**
 * A full scrcpy session: H.264 video, control and clipboard over one adb
 * connection. This replaces screenshot polling (~1 fps) with a hardware video
 * stream (up to 60 fps) and turns mouse/keyboard input into native Android
 * events instead of one adb process per tap.
 *
 * "desktop" mode asks scrcpy for a new landscape virtual display, so apps can
 * run in a computer-sized screen while the phone's own display is untouched.
 */

const REMOTE_SERVER = '/data/local/tmp/phoneexplorer-scrcpy-server.jar';
const START_TIMEOUT_MS = 20_000;
const PHONE_MAX_SIZE = 1920;
const VIDEO_BIT_RATE = 12_000_000;
const MAX_FPS = 60;
/** width x height / dpi for the virtual desktop display. */
export const DESKTOP_DISPLAY = '1920x1080/200';

const POINTER_MOUSE = -1n;
const POINTER_FINGER = -2n;
const MOTION = { Down: 0, Up: 1, Move: 2, HoverMove: 7 } as const;
const PRINTABLE_ASCII = /^[\x20-\x7E\n]*$/;
const SCROLL_UNIT = 1;

interface ClientLike {
  close(): Promise<void>;
  exited: Promise<void>;
  output: ReadableStream<string>;
  controller?: ScrcpyControlMessageWriter;
  clipboard?: ReadableStream<string>;
  videoStream?: Promise<{
    width: number;
    height: number;
    metadata: { codec: number };
    stream: ReadableStream<{ type: 'configuration' | 'data'; data: Uint8Array; keyframe?: boolean; pts?: bigint }>;
  }>;
}

export interface MirrorSink {
  onStatus(status: 'starting' | 'live' | 'stopped' | 'error', message?: string, codec?: number): void;
  onVideo(packet: MirrorVideoPacket): void;
  onClipboard(text: string): void;
  onLog(message: string): void;
}

export interface MirrorStartOptions {
  serial: string;
  mode: MirrorMode;
  serverPath: string;
  inputMode?: 'uhid' | 'inject';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ScrcpyMirror {
  private video: { width: number; height: number } | null = null;
  private client: ClientLike | null = null;
  private writer: ScrcpyControlMessageWriter | null = null;
  private readonly uhid = new UhidTouchController();
  private token = 0;
  private buttons = 0;
  private clipboardSequence = 1n;
  private currentMode: MirrorMode = 'phone';
  private currentSerial: string | null = null;

  constructor(private readonly sink: MirrorSink) {}

  get active(): boolean {
    return this.client !== null;
  }

  get mode(): MirrorMode {
    return this.currentMode;
  }

  get serial(): string | null {
    return this.currentSerial;
  }

  get activeInputEngine(): 'uhid' | 'scrcpy' {
    return this.currentMode === 'phone' && this.uhid.ready ? 'uhid' : 'scrcpy';
  }

  async start(options: MirrorStartOptions): Promise<void> {
    await this.stop();
    const token = ++this.token;
    this.currentMode = options.mode;
    this.currentSerial = options.serial;
    this.sink.onStatus('starting');
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        this.connect(options, token),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The video stream did not start within 20 seconds.')), START_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      if (token === this.token) {
        await this.stop();
        this.sink.onStatus('error', messageOf(error));
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async connect(options: MirrorStartOptions, token: number): Promise<void> {
    const [data, adbModule, tcpModule, scrcpyModule] = await Promise.all([
      fs.readFile(options.serverPath),
      import('@yume-chan/adb'),
      import('@yume-chan/adb-server-node-tcp'),
      import('@yume-chan/adb-scrcpy'),
    ]);
    if (token !== this.token) return;
    const port = Number(process.env.ANDROID_ADB_SERVER_PORT ?? 5037) || 5037;
    const server = new adbModule.AdbServerClient(
      new tcpModule.AdbServerNodeTcpConnector({ host: '127.0.0.1', port }),
    );
    const adb = await server.createAdb({ serial: options.serial });
    const payload = new Uint8Array(data);
    await scrcpyModule.AdbScrcpyClient.pushServer(
      adb,
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }) as unknown as never,
      REMOTE_SERVER,
    );
    if (token !== this.token) return;

    const desktop = options.mode === 'desktop';
    const scrcpyOptions = new scrcpyModule.AdbScrcpyOptions3_3_3<true>({
      video: true,
      audio: false,
      control: true,
      videoCodec: 'h264',
      videoBitRate: VIDEO_BIT_RATE,
      maxFps: MAX_FPS,
      maxSize: desktop ? 0 : PHONE_MAX_SIZE,
      stayAwake: true,
      powerOn: true,
      clipboardAutosync: true,
      logLevel: 'info',
      ...(desktop ? { newDisplay: DESKTOP_DISPLAY, displayImePolicy: 'hide' as const } : {}),
    });
    const client = (await scrcpyModule.AdbScrcpyClient.start(
      adb,
      REMOTE_SERVER,
      scrcpyOptions,
    )) as unknown as ClientLike;
    if (token !== this.token) {
      await client.close().catch(() => undefined);
      return;
    }
    if (!client.controller || !client.videoStream) {
      await client.close().catch(() => undefined);
      throw new Error('scrcpy started without video or control.');
    }
    this.client = client;
    this.writer = client.controller;
    this.buttons = 0;
    if (!desktop && options.inputMode !== 'inject') {
      const probe = async (command: string) =>
        (await adb.subprocess.noneProtocol.spawnWaitText(command).catch(() => '')).trim();
      const supported = await probe('test -c /dev/uhid && test -w /dev/uhid && echo supported');
      if (token !== this.token) return;
      if (supported === 'supported') {
        const registered = await this.uhid.init(client.controller, async () => {
          for (let attempt = 0; attempt < 8 && token === this.token; attempt++) {
            const names = await probe('cat /proc/bus/input/devices');
            if (names.includes('PhoneExplorer Touch') && names.includes('PhoneExplorer Keys')) return true;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return false;
        });
        if (token !== this.token) return;
        if (!registered) {
          // A failed UHID open can terminate the scrcpy controller. Do not reuse it.
          this.client = null;
          this.writer = null;
          await client.close().catch(() => undefined);
          if (token !== this.token) return;
          this.sink.onLog('UHID unavailable. Restarting once with scrcpy injection.');
          return this.connect({ ...options, inputMode: 'inject' }, token);
        }
        this.sink.onLog('Android registered both UHID devices.');
      } else {
        this.sink.onLog('UHID device unavailable. Using scrcpy injection.');
      }
    }
    void this.pumpOutput(client);
    void this.pumpClipboard(client);
    const finish = (): void => {
      if (this.client !== client) return;
      this.client = null;
      this.writer = null;
      void this.uhid.destroy();
      this.sink.onStatus('stopped', 'The phone ended the mirror session.');
    };
    void client.exited.then(finish, finish);

    const video = await client.videoStream;
    if (token !== this.token || this.client !== client) return;
    this.video = video;
    const { metadata, stream } = video;
    this.sink.onStatus('live', undefined, metadata.codec);
    void this.pumpVideo(stream, token);
  }

  private async pumpVideo(stream: NonNullable<Awaited<ClientLike['videoStream']>>['stream'], token: number): Promise<void> {
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || token !== this.token) break;
        this.sink.onVideo({
          type: value.type,
          data: value.data,
          ...(value.type === 'data'
            ? { keyframe: Boolean(value.keyframe), ...(value.pts !== undefined ? { pts: value.pts.toString() } : {}) }
            : {}),
        });
      }
    } catch (error) {
      if (token === this.token) this.sink.onLog(`video stream ended: ${messageOf(error)}`);
    } finally {
      reader.releaseLock();
    }
  }

  private async pumpOutput(client: ClientLike): Promise<void> {
    try {
      const reader = client.output.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const line = String(value).trim();
        if (line) this.sink.onLog(line);
      }
    } catch {
      // The output closes with the server.
    }
  }

  private async pumpClipboard(client: ClientLike): Promise<void> {
    if (!client.clipboard) return;
    try {
      const reader = client.clipboard.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) this.sink.onClipboard(value);
      }
    } catch {
      // Clipboard sync stops with the session.
    }
  }

  async stop(): Promise<void> {
    this.token += 1;
    this.video = null;
    const client = this.client;
    this.client = null;
    this.writer = null;
    this.buttons = 0;
    await this.uhid.destroy();
    if (client) {
      await client.close().catch(() => undefined);
      this.sink.onStatus('stopped');
    }
  }

  private ensure(): ScrcpyControlMessageWriter {
    if (!this.writer) throw new Error('The live mirror is not running.');
    return this.writer;
  }

  /** Paste arbitrary Unicode by putting it on the phone clipboard first. */
  async pasteText(text: string): Promise<void> {
    const sequence = this.clipboardSequence;
    this.clipboardSequence += 1n;
    await this.ensure().setClipboard({ sequence, paste: true, content: text });
  }

  async send(input: MirrorInput): Promise<void> {
    const writer = this.ensure();
    switch (input.type) {
      case 'pointer':
        return this.pointer(writer, input);
      case 'scroll':
        await writer.injectScroll({
          pointerX: Math.round(input.x * (input.videoWidth - 1)),
          pointerY: Math.round(input.y * (input.videoHeight - 1)),
          videoWidth: input.videoWidth,
          videoHeight: input.videoHeight,
          scrollX: -input.dx * SCROLL_UNIT,
          scrollY: -input.dy * SCROLL_UNIT,
          buttons: 0,
        });
        return;
      case 'key':
        await writer.injectKeyCode({
          action: input.action === 'down' ? 0 : 1,
          keyCode: input.keyCode as AndroidKeyCode,
          repeat: input.repeat,
          metaState: input.metaState as AndroidKeyEventMeta,
        });
        return;
      case 'text':
        if (PRINTABLE_ASCII.test(input.text)) await writer.injectText(input.text);
        else await this.pasteText(input.text);
        return;
      case 'nav': {
        if (
          this.currentMode === 'phone' &&
          this.uhid.ready &&
          (input.key === 'home' || input.key === 'back')
        ) {
          await this.uhid.pressNav(input.key);
          return;
        }
        const keyCode = NAV_KEYCODES[input.key] as AndroidKeyCode;
        await writer.injectKeyCode({ action: 0, keyCode, repeat: 0, metaState: 0 });
        await writer.injectKeyCode({ action: 1, keyCode, repeat: 0, metaState: 0 });
        return;
      }
      case 'paste':
        // Handled by the caller, which owns the Mac clipboard.
        return;
    }
  }

  /** Normalized automation tap routed via UHID when active, else scrcpy injectTouch. */
  async tapNormalized(nx: number, ny: number, width: number, height: number): Promise<void> {
    const writer = this.ensure();
    if (this.currentMode === 'phone' && this.uhid.ready) {
      await this.uhid.tap(nx, ny);
      return;
    }
    if (this.video && this.video.width > 0 && this.video.height > 0) {
      ({ width, height } = this.video);
    }
    const px = Math.round(Math.max(0, Math.min(1, nx)) * Math.max(1, width - 1));
    const py = Math.round(Math.max(0, Math.min(1, ny)) * Math.max(1, height - 1));
    await writer.injectTouch({
      action: MOTION.Down,
      pointerId: POINTER_FINGER,
      pointerX: px,
      pointerY: py,
      videoWidth: width,
      videoHeight: height,
      pressure: 1,
      buttons: 0,
      actionButton: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 28));
    await writer.injectTouch({
      action: MOTION.Up,
      pointerId: POINTER_FINGER,
      pointerX: px,
      pointerY: py,
      videoWidth: width,
      videoHeight: height,
      pressure: 0,
      buttons: 0,
      actionButton: 0,
    });
  }

  async longPressNormalized(
    nx: number,
    ny: number,
    durationMs: number,
    width: number,
    height: number,
  ): Promise<void> {
    const writer = this.ensure();
    if (this.currentMode === 'phone' && this.uhid.ready) {
      await this.uhid.tap(nx, ny, Math.max(300, durationMs));
      return;
    }
    if (this.video && this.video.width > 0 && this.video.height > 0) {
      ({ width, height } = this.video);
    }
    const px = Math.round(Math.max(0, Math.min(1, nx)) * Math.max(1, width - 1));
    const py = Math.round(Math.max(0, Math.min(1, ny)) * Math.max(1, height - 1));
    await writer.injectTouch({
      action: MOTION.Down,
      pointerId: POINTER_FINGER,
      pointerX: px,
      pointerY: py,
      videoWidth: width,
      videoHeight: height,
      pressure: 1,
      buttons: 0,
      actionButton: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, Math.max(300, durationMs)));
    await writer.injectTouch({
      action: MOTION.Up,
      pointerId: POINTER_FINGER,
      pointerX: px,
      pointerY: py,
      videoWidth: width,
      videoHeight: height,
      pressure: 0,
      buttons: 0,
      actionButton: 0,
    });
  }

  async swipeNormalized(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs: number,
    width: number,
    height: number,
  ): Promise<void> {
    const writer = this.ensure();
    if (this.currentMode === 'phone' && this.uhid.ready) {
      await this.uhid.swipe(x1, y1, x2, y2, durationMs);
      return;
    }
    if (this.video && this.video.width > 0 && this.video.height > 0) {
      ({ width, height } = this.video);
    }
    const steps = Math.max(4, Math.min(30, Math.round(durationMs / 16)));
    const delay = Math.max(8, Math.round(durationMs / steps));
    const sx = Math.max(0, Math.min(1, x1));
    const sy = Math.max(0, Math.min(1, y1));
    const ex = Math.max(0, Math.min(1, x2));
    const ey = Math.max(0, Math.min(1, y2));
    await writer.injectTouch({
      action: MOTION.Down,
      pointerId: POINTER_FINGER,
      pointerX: Math.round(sx * Math.max(1, width - 1)),
      pointerY: Math.round(sy * Math.max(1, height - 1)),
      videoWidth: width,
      videoHeight: height,
      pressure: 1,
      buttons: 0,
      actionButton: 0,
    });
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await new Promise((resolve) => setTimeout(resolve, delay));
      await writer.injectTouch({
        action: MOTION.Move,
        pointerId: POINTER_FINGER,
        pointerX: Math.round((sx + (ex - sx) * t) * Math.max(1, width - 1)),
        pointerY: Math.round((sy + (ey - sy) * t) * Math.max(1, height - 1)),
        videoWidth: width,
        videoHeight: height,
        pressure: 1,
        buttons: 0,
        actionButton: 0,
      });
    }
    await writer.injectTouch({
      action: MOTION.Up,
      pointerId: POINTER_FINGER,
      pointerX: Math.round(ex * Math.max(1, width - 1)),
      pointerY: Math.round(ey * Math.max(1, height - 1)),
      videoWidth: width,
      videoHeight: height,
      pressure: 0,
      buttons: 0,
      actionButton: 0,
    });
  }

  async pressNav(key: MirrorNavKey): Promise<void> {
    await this.send({ type: 'nav', key });
  }

  async typeText(text: string): Promise<void> {
    await this.send({ type: 'text', text });
  }

  private async pointer(
    writer: ScrcpyControlMessageWriter,
    input: Extract<MirrorInput, { type: 'pointer' }>,
  ): Promise<void> {
    const mouse = this.currentMode === 'desktop';
    const previous = this.buttons;
    const buttons = mouse ? input.buttons : input.action === 'up' || input.action === 'hover' ? 0 : 1;
    const action =
      input.action === 'down'
        ? MOTION.Down
        : input.action === 'up'
          ? MOTION.Up
          : input.action === 'hover'
            ? MOTION.HoverMove
            : MOTION.Move;
    // A finger cannot hover; drop hover moves outside desktop mode.
    if (!mouse && action === MOTION.HoverMove) return;
    if (!mouse && this.uhid.ready) {
      const uhidAction = action === MOTION.Down ? 'down' : action === MOTION.Up ? 'up' : 'move';
      await this.uhid.sendPointer(uhidAction, input.x, input.y);
      return;
    }
    const actionButton =
      input.action === 'down' ? buttons & ~previous : input.action === 'up' ? previous & ~buttons : 0;
    this.buttons = buttons;
    await writer.injectTouch({
      action,
      pointerId: mouse ? POINTER_MOUSE : POINTER_FINGER,
      pointerX: Math.round(input.x * (input.videoWidth - 1)),
      pointerY: Math.round(input.y * (input.videoHeight - 1)),
      videoWidth: input.videoWidth,
      videoHeight: input.videoHeight,
      pressure: action === MOTION.Up || action === MOTION.HoverMove ? 0 : 1,
      buttons: mouse ? buttons : 0,
      actionButton: mouse ? actionButton : 0,
    });
  }
}
