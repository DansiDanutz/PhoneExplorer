import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { AirPlayStatus } from '../../shared/types';
import { AnnexBNalSplitter, H264_CODEC_ID } from './esp32-ios';
import type { MirrorSink } from './scrcpy-mirror';

const CANDIDATE_BINS = [
  '/opt/homebrew/bin/uxplay',
  '/usr/local/bin/uxplay',
  '/usr/bin/uxplay',
];

function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface AirPlayStartOptions {
  receiverName?: string;
  customPath?: string;
  args?: string[];
}

/**
 * Clean-room subprocess adapter for an external, user-installed AirPlay H.264
 * receiver (e.g., `uxplay` over stdout pipe). PhoneExplorer never links or
 * bundles GPL AirPlay receiver code; it only consumes Annex-B H.264 frames over
 * standard output.
 */
export class AirPlayReceiver {
  private child: ChildProcessWithoutNullStreams | null = null;
  private splitter = new AnnexBNalSplitter();
  private receiverName = 'PhoneExplorer';
  private token = 0;

  constructor(
    private readonly sink: Pick<MirrorSink, 'onStatus' | 'onVideo' | 'onLog'>,
    private readonly getCustomPath: () => string = () => '',
  ) {}

  get active(): boolean {
    return this.child !== null;
  }

  resolveBinary(overridePath?: string): string | null {
    const candidates = [
      overridePath?.trim(),
      this.getCustomPath().trim(),
      process.env.PHONEEXPLORER_AIRPLAY_BIN?.trim(),
      ...CANDIDATE_BINS,
    ].filter((value): value is string => Boolean(value));

    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return findOnPath('uxplay');
  }

  probe(overridePath?: string): AirPlayStatus {
    const bin = this.resolveBinary(overridePath);
    return {
      available: Boolean(bin),
      binaryPath: bin,
      running: this.child !== null,
      receiverName: this.receiverName,
      ...(bin
        ? {}
        : {
            hint: 'Install an AirPlay receiver (e.g., `brew install uxplay`) or set its path in Settings.',
          }),
    };
  }

  async start(options: AirPlayStartOptions = {}): Promise<void> {
    await this.stop();
    const bin = this.resolveBinary(options.customPath);
    if (!bin) {
      throw new Error(
        'No external AirPlay receiver binary found. Install `uxplay` (`brew install uxplay`) or configure an ESP32-S3 board.',
      );
    }
    const token = ++this.token;
    this.receiverName = options.receiverName?.trim() || 'PhoneExplorer';
    this.splitter = new AnnexBNalSplitter();
    const args = options.args ?? ['-n', this.receiverName, '-vs', 'fdsink'];

    this.sink.onStatus('starting');
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.sink.onStatus('live', undefined, H264_CODEC_ID);
    this.sink.onLog(`AirPlay receiver listening as "${this.receiverName}" (${bin})`);

    child.stdout.on('data', (chunk: Buffer) => {
      if (token !== this.token) return;
      for (const packet of this.splitter.push(chunk)) {
        this.sink.onVideo(packet);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.sink.onLog(`[airplay] ${text}`);
    });

    child.once('error', (error) => {
      if (token !== this.token) return;
      this.child = null;
      this.sink.onStatus('error', error.message);
    });

    child.once('exit', () => {
      if (token !== this.token) return;
      for (const packet of this.splitter.end()) {
        this.sink.onVideo(packet);
      }
      if (this.child === child) {
        this.child = null;
        this.sink.onStatus('stopped', 'AirPlay receiver exited.');
      }
    });
  }

  async stop(): Promise<void> {
    this.token += 1;
    const child = this.child;
    this.child = null;
    if (child) {
      if (!child.killed) child.kill('SIGTERM');
      this.sink.onStatus('stopped');
    }
  }
}
