import { execFile } from 'node:child_process';
import net from 'node:net';
import { ANDROID_KEY, type MirrorVideoPacket } from '../../shared/mirror-keys';
import type { Esp32DeviceConfig, KeyAction } from '../../shared/types';
import type { MirrorSink } from './scrcpy-mirror';

const ANDROID_TO_ESP32_KEY: Record<number, string> = {
  [ANDROID_KEY.ENTER]: 'enter',
  [ANDROID_KEY.DEL]: 'backspace',
  [ANDROID_KEY.FORWARD_DEL]: 'delete',
  [ANDROID_KEY.TAB]: 'tab',
  [ANDROID_KEY.SPACE]: 'space',
  [ANDROID_KEY.ESCAPE]: 'esc',
  [ANDROID_KEY.DPAD_UP]: 'up',
  [ANDROID_KEY.DPAD_DOWN]: 'down',
  [ANDROID_KEY.DPAD_LEFT]: 'left',
  [ANDROID_KEY.DPAD_RIGHT]: 'right',
  [ANDROID_KEY.MOVE_HOME]: 'home',
  [ANDROID_KEY.MOVE_END]: 'end',
  [ANDROID_KEY.PAGE_UP]: 'pageup',
  [ANDROID_KEY.PAGE_DOWN]: 'pagedown',
};

/** Translate an Android keycode + metaState from MirrorInput into an ESP32 HID `key` command. */
export function androidKeyToEsp32Command(keyCode: number, metaState = 0): string | null {
  let name: string | undefined = ANDROID_TO_ESP32_KEY[keyCode];
  if (!name) {
    if (keyCode >= 29 && keyCode <= 54) name = String.fromCharCode(97 + (keyCode - 29));
    else if (keyCode >= 7 && keyCode <= 16) name = String(keyCode - 7);
  }
  if (!name) return null;
  const parts: string[] = [];
  if (metaState & 0x1000) parts.push('cmd');
  if (metaState & 0x2) parts.push('alt');
  if (metaState & 0x1) parts.push('shift');
  parts.push(name);
  return `key ${parts.join('+')}`;
}

/** Matches `ScrcpyVideoCodecId.H264` (`"h264"` big-endian). */
export const H264_CODEC_ID = 0x68_32_36_34;
export const ESP32_MAX_ABS = 32767;
export const ESP32_DEFAULT_VIDEO_PORT = 7201;
export const ESP32_DEFAULT_CONTROL_PORT = 7202;

const START_CODE_4 = Buffer.from([0x00, 0x00, 0x00, 0x01]);
const TYPE_CHUNK_SIZE = 32;
const DEFAULT_CMD_TIMEOUT_MS = 8_000;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findStartCodes(buf: Uint8Array): Array<{ codeStart: number; bodyStart: number }> {
  const hits: Array<{ codeStart: number; bodyStart: number }> = [];
  let i = 0;
  while (i + 3 <= buf.length) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      const codeStart = i > 0 && buf[i - 1] === 0 ? i - 1 : i;
      hits.push({ codeStart, bodyStart: i + 3 });
      i += 3;
    } else {
      i += 1;
    }
  }
  return hits;
}

/**
 * Splits raw Annex-B H.264 byte streams (from ESP32-S3 TCP `:7201` or an
 * external AirPlay receiver pipe) into WebCodecs `MirrorVideoPacket`s.
 */
export class AnnexBNalSplitter {
  private buffer: Buffer = Buffer.alloc(0);
  private sps: Buffer | null = null;
  private pps: Buffer | null = null;
  private configEmitted = false;
  private pendingPrefixNals: Buffer[] = [];

  push(chunk: Uint8Array): MirrorVideoPacket[] {
    if (chunk.length === 0) return [];
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)]);
    const starts = findStartCodes(this.buffer);
    if (starts.length === 0) {
      // Keep up to last 3 bytes in case a start code straddles chunks.
      if (this.buffer.length > 3) {
        this.buffer = this.buffer.subarray(this.buffer.length - 3);
      }
      return [];
    }

    const packets: MirrorVideoPacket[] = [];
    for (let idx = 0; idx < starts.length - 1; idx += 1) {
      const current = starts[idx]!;
      const next = starts[idx + 1]!;
      const nal = this.buffer.subarray(current.bodyStart, next.codeStart);
      if (nal.length > 0) {
        packets.push(...this.handleNal(nal));
      }
    }

    const tail = starts[starts.length - 1]!;
    this.buffer = Buffer.from(this.buffer.subarray(tail.codeStart));
    return packets;
  }

  flush(): MirrorVideoPacket[] {
    const starts = findStartCodes(this.buffer);
    this.buffer = Buffer.alloc(0);
    if (starts.length === 0) return [];
    const packets: MirrorVideoPacket[] = [];
    for (let idx = 0; idx < starts.length; idx += 1) {
      const start = starts[idx]!;
      const end = idx + 1 < starts.length ? starts[idx + 1]!.codeStart : undefined;
      const nal = end !== undefined ? this.buffer.subarray(start.bodyStart, end) : Buffer.alloc(0);
      if (nal.length > 0) packets.push(...this.handleNal(nal));
    }
    return packets;
  }

  /** Flush remaining trailing NAL directly when EOF closes the stream. */
  end(finalChunk?: Uint8Array): MirrorVideoPacket[] {
    const out = finalChunk ? this.push(finalChunk) : [];
    const starts = findStartCodes(this.buffer);
    if (starts.length > 0) {
      const tail = starts[starts.length - 1]!;
      const nal = this.buffer.subarray(tail.bodyStart);
      if (nal.length > 0) {
        out.push(...this.handleNal(nal));
      }
    }
    this.buffer = Buffer.alloc(0);
    this.pendingPrefixNals = [];
    return out;
  }

  latestConfig(): MirrorVideoPacket | null {
    if (!this.sps || !this.pps) return null;
    return {
      type: 'configuration',
      data: new Uint8Array(Buffer.concat([START_CODE_4, this.sps, START_CODE_4, this.pps])),
    };
  }

  private handleNal(nal: Buffer): MirrorVideoPacket[] {
    const nalType = nal[0]! & 0x1f;
    const out: MirrorVideoPacket[] = [];

    if (nalType === 7) {
      if (!this.sps || !this.sps.equals(nal)) {
        this.sps = Buffer.from(nal);
        this.configEmitted = false;
      }
      if (this.sps && this.pps && !this.configEmitted) {
        this.configEmitted = true;
        out.push(this.latestConfig()!);
      }
      return out;
    }

    if (nalType === 8) {
      if (!this.pps || !this.pps.equals(nal)) {
        this.pps = Buffer.from(nal);
        this.configEmitted = false;
      }
      if (this.sps && this.pps && !this.configEmitted) {
        this.configEmitted = true;
        out.push(this.latestConfig()!);
      }
      return out;
    }

    if (nalType === 6 || nalType === 9) {
      // Buffer SEI/AUD units to accompany the next slice access unit.
      if (nalType === 6) this.pendingPrefixNals.push(Buffer.from(nal));
      return out;
    }

    if (nalType === 5 || nalType === 1) {
      if (nalType === 5 && !this.configEmitted) {
        const cfg = this.latestConfig();
        if (cfg) {
          this.configEmitted = true;
          out.push(cfg);
        }
      }
      const parts: Buffer[] = [];
      for (const prefix of this.pendingPrefixNals) {
        parts.push(START_CODE_4, prefix);
      }
      this.pendingPrefixNals = [];
      parts.push(START_CODE_4, nal);
      out.push({
        type: 'data',
        data: new Uint8Array(Buffer.concat(parts)),
        keyframe: nalType === 5,
      });
    }

    return out;
  }
}

/**
 * Clean-room TCP HID client speaking the MIT `esp32-iphone-agent` line
 * protocol (`ping`, `home`, `move`, `abs`, `press`, `release`, `click`,
 * `scroll`, `type`, `key`, `homescreen`, `reset`).
 */
export function relativePointerDelta(from: number, to: number): number {
  return Math.round(clamp01(to) * 320) - Math.round(clamp01(from) * 320);
}

export class Esp32HidClient {
  private queue: Promise<unknown> = Promise.resolve();
  private relCursor = { x: 0, y: 0 };

  constructor(private readonly config: Esp32DeviceConfig) {}

  async sendCommand(command: string, timeoutMs = DEFAULT_CMD_TIMEOUT_MS): Promise<string> {
    const run = async (): Promise<string> => {
      return await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection({
          host: this.config.host,
          port: this.config.controlPort,
        });
        let settled = false;
        let lineBuffer = '';
        const timer = setTimeout(() => {
          finish(new Error(`ESP32 HID command "${command}" timed out after ${timeoutMs} ms.`));
        }, timeoutMs);

        const finish = (error: Error | null, reply?: string): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          if (error) reject(error);
          else resolve(reply ?? 'ok');
        };

        socket.on('error', (error) => finish(error));
        socket.on('connect', () => {
          socket.write(`${command}\n`);
        });
        socket.on('data', (chunk) => {
          lineBuffer += chunk.toString('utf8');
          const newline = lineBuffer.indexOf('\n');
          if (newline < 0) return;
          const line = lineBuffer.slice(0, newline).trim();
          if (line.startsWith('err ')) {
            finish(new Error(line.slice(4).trim() || 'ESP32 command failed'));
            return;
          }
          finish(null, line);
        });
        socket.on('close', () => {
          if (!settled) {
            const trimmed = lineBuffer.trim();
            if (trimmed.startsWith('err ')) {
              finish(new Error(trimmed.slice(4).trim() || 'ESP32 command failed'));
            } else if (trimmed) {
              finish(null, trimmed);
            } else {
              finish(new Error(`ESP32 closed connection before replying to "${command}".`));
            }
          }
        });
      });
    };

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async ping(timeoutMs = 1500): Promise<boolean> {
    try {
      const reply = await this.sendCommand('ping', timeoutMs);
      return reply === 'ok' || reply.startsWith('ok ');
    } catch {
      return false;
    }
  }

  async moveTo(nx: number, ny: number): Promise<void> {
    const x = clamp01(nx);
    const y = clamp01(ny);
    if (this.config.pointerMode === 'abs') {
      const ax = Math.round(x * ESP32_MAX_ABS);
      const ay = Math.round(y * ESP32_MAX_ABS);
      await this.sendCommand(`abs ${ax} ${ay}`);
      await sleep(60);
      return;
    }
    await this.sendCommand('home');
    // Relative mode scales across a ~320-unit logical AssistiveTouch plane.
    const dx = Math.round(x * 320);
    const dy = Math.round(y * 320);
    await this.sendCommand(`move ${dx} ${dy}`);
    this.relCursor = { x, y };
    await sleep(40);
  }

  async tap(nx: number, ny: number): Promise<void> {
    await this.moveTo(nx, ny);
    await this.sendCommand('click');
  }

  async longPress(nx: number, ny: number, durationMs = 700): Promise<void> {
    await this.moveTo(nx, ny);
    await this.sendCommand('press');
    await sleep(Math.max(300, durationMs));
    await this.sendCommand('release');
  }

  async swipe(x1: number, y1: number, x2: number, y2: number, durationMs = 320): Promise<void> {
    const sx = clamp01(x1);
    const sy = clamp01(y1);
    const ex = clamp01(x2);
    const ey = clamp01(y2);
    await this.moveTo(sx, sy);
    await this.sendCommand('press');

    const steps = Math.max(4, Math.min(16, Math.round(durationMs / 25)));
    const delay = Math.max(12, Math.round(durationMs / steps));
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const px = sx + (ex - sx) * t;
      const py = sy + (ey - sy) * t;
      await sleep(delay);
      if (this.config.pointerMode === 'abs') {
        await this.sendCommand(`abs ${Math.round(px * ESP32_MAX_ABS)} ${Math.round(py * ESP32_MAX_ABS)}`);
      } else {
        const dx = relativePointerDelta(this.relCursor.x, px);
        const dy = relativePointerDelta(this.relCursor.y, py);
        if (dx !== 0 || dy !== 0) {
          await this.sendCommand(`move ${dx} ${dy}`);
          this.relCursor = { x: px, y: py };
        }
      }
    }
    await this.sendCommand('release');
  }

  async scroll(vertical: number, horizontal = 0): Promise<void> {
    await this.sendCommand(`scroll ${Math.round(vertical)} ${Math.round(horizontal)}`);
  }

  async press(key: KeyAction): Promise<void> {
    switch (key) {
      case 'home':
        await this.sendCommand('homescreen');
        return;
      case 'back':
        await this.swipe(0.015, 0.5, 0.42, 0.5, 220);
        return;
      case 'recents':
        await this.swipe(0.5, 0.98, 0.5, 0.65, 380);
        return;
      case 'power':
        await this.sendCommand('key power');
        return;
      case 'wake':
        await this.sendCommand('ping');
        return;
      case 'volume_up':
        await this.sendCommand('key vol+');
        return;
      case 'volume_down':
        await this.sendCommand('key vol-');
        return;
    }
  }

  async typeText(text: string): Promise<void> {
    const ascii = text.replace(/\r\n?/g, '\n').replace(/[^\x20-\x7E\n]/g, ' ');
    for (const [index, line] of ascii.split('\n').entries()) {
      if (index > 0) await this.sendCommand('key enter');
      for (let i = 0; i < line.length; i += TYPE_CHUNK_SIZE) {
        const chunk = line.slice(i, i + TYPE_CHUNK_SIZE);
        if (chunk) await this.sendCommand(`type ${chunk}`);
      }
    }
  }

  async pressAndroidKey(keyCode: number, metaState = 0): Promise<boolean> {
    const cmd = androidKeyToEsp32Command(keyCode, metaState);
    if (!cmd) return false;
    await this.sendCommand(cmd);
    return true;
  }

  async reset(): Promise<void> {
    await this.sendCommand('reset').catch(() => this.sendCommand('release'));
  }
}

/**
 * Streams raw H.264 AirPlay frames from an ESP32-S3 (`TCP :7201`) into
 * PhoneExplorer's WebCodecs `MirrorSink`.
 */
export class Esp32VideoStream {
  private socket: net.Socket | null = null;
  private pendingSocket: net.Socket | null = null;
  private pendingReject: ((error: Error) => void) | null = null;
  private splitter = new AnnexBNalSplitter();
  private token = 0;

  constructor(private readonly sink: Pick<MirrorSink, 'onStatus' | 'onVideo' | 'onLog'>) {}

  get active(): boolean {
    return this.socket !== null;
  }

  async start(config: Esp32DeviceConfig): Promise<void> {
    await this.stop();
    const token = ++this.token;
    this.splitter = new AnnexBNalSplitter();
    this.sink.onStatus('starting');

    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({
        host: config.host,
        port: config.videoPort || ESP32_DEFAULT_VIDEO_PORT,
      });
      this.pendingSocket = socket;
      this.pendingReject = reject;
      let connected = false;
      const timer = setTimeout(() => {
        if (!connected) {
          socket.destroy();
          const err = new Error(
            `ESP32 video stream on ${config.host}:${config.videoPort} did not connect within 8 seconds.`,
          );
          if (token === this.token) this.sink.onStatus('error', err.message);
          reject(err);
        }
      }, 8_000);

      socket.once('connect', () => {
        if (token !== this.token) {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error('ESP32 video stream startup cancelled.'));
          return;
        }
        connected = true;
        clearTimeout(timer);
        this.socket = socket;
        this.pendingSocket = null;
        this.pendingReject = null;
        this.sink.onStatus('live', undefined, H264_CODEC_ID);
        this.sink.onLog(`ESP32 video stream live from ${config.host}:${config.videoPort}`);
        resolve();
      });

      socket.on('data', (chunk) => {
        if (token !== this.token) return;
        for (const packet of this.splitter.push(chunk)) {
          this.sink.onVideo(packet);
        }
      });

      socket.on('error', (error) => {
        clearTimeout(timer);
        if (token !== this.token) return;
        this.socket = null;
        this.sink.onStatus('error', error.message);
        if (!connected) reject(error);
      });

      socket.on('close', () => {
        clearTimeout(timer);
        if (token !== this.token) return;
        if (!connected) {
          this.pendingSocket = null;
          this.pendingReject = null;
          reject(new Error('ESP32 connection closed during startup.'));
          return;
        }
        const tail = this.splitter.end();
        for (const packet of tail) this.sink.onVideo(packet);
        if (this.socket === socket) {
          this.socket = null;
          this.sink.onStatus('stopped', 'ESP32 video stream closed.');
        }
      });
    });
  }

  async stop(): Promise<void> {
    this.token += 1;
    this.pendingReject?.(new Error('ESP32 video stream startup cancelled.'));
    this.pendingReject = null;
    this.pendingSocket?.destroy();
    this.pendingSocket = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.destroy();
      this.sink.onStatus('stopped');
    }
  }
}

export interface Esp32CliDevice {
  id: string;
  name: string;
  paired: boolean;
  connected: boolean;
}

/** Optional discovery of BLE-paired boards via `esp32agent devices --json` if installed. */
export async function listEsp32AgentDevices(bin = 'esp32agent'): Promise<Esp32CliDevice[]> {
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(bin, ['devices', '--json'], { timeout: 3_000, encoding: 'utf8' }, (err, out) => {
        if (err) reject(err);
        else resolve(String(out));
      });
    });
    const parsed = JSON.parse(stdout) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        id: String(item.id ?? ''),
        name: String(item.name ?? 'ESP32 Agent'),
        paired: Boolean(item.paired),
        connected: Boolean(item.connected),
      }))
      .filter((item) => Boolean(item.id));
  } catch {
    return [];
  }
}
