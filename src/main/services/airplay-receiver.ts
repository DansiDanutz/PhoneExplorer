import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

/** UxPlay runs out of process. Only encoded Annex-B video enters the decoder. */
export class AirPlayReceiver {
  private child: ChildProcessWithoutNullStreams | null = null;
  private reader: ChildProcessWithoutNullStreams | null = null;
  private directory?: string;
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
    const configured = overridePath?.trim() || this.getCustomPath().trim();
    if (configured) return existsSync(configured) ? configured : null;
    const candidates = [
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
    this.cleanup();
    const bin = this.resolveBinary(options.customPath);
    if (!bin) {
      throw new Error(
        'No external AirPlay receiver binary found. Install `uxplay` (`brew install uxplay`) or configure an ESP32-S3 board.',
      );
    }
    const token = ++this.token;
    this.receiverName = options.receiverName?.trim() || 'PhoneExplorer';
    const splitter = new AnnexBNalSplitter();
    this.sink.onStatus('starting');
    const fail = (error: Error) => {
      if (token !== this.token) return;
      this.cleanup();
      this.sink.onStatus('error', error.message);
    };
    const launch = async (command: string, args: string[], reader: boolean) => {
      const proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      if (reader) this.reader = proc;
      else this.child = proc;
      proc.on('error', fail);
      await new Promise<void>((resolve, reject) => {
        proc.once('error', reject);
        proc.once('spawn', () => { proc.off('error', reject); resolve(); });
      });
      if (token !== this.token) throw new Error('AirPlay receiver startup cancelled.');
      proc.stderr.on('data', (data) => this.sink.onLog(`[airplay] ${String(data).trim()}`));
      return proc;
    };
    try {
      let args = options.args;
      if (!args) {
        // -vs selects the decoded sink. -vdmp appends .h264 to its output basename.
        this.directory = mkdtempSync(join(tmpdir(), 'phoneexplorer-airplay-'));
        const base = join(this.directory, 'video');
        const fifo = base + '.h264';
        execFileSync('mkfifo', [fifo]);
        const reader = await launch('/bin/cat', [fifo], true);
        reader.once('close', () => fail(new Error('AirPlay video pipe closed.')));
        args = ['-n', this.receiverName, '-vs', 'fakesink', '-vdmp', base];
      }
      const child = await launch(bin, args, false);
      const stream = (this.reader ?? child).stdout;
      if (this.reader) child.stdout.resume();
      stream.on('data', (chunk: Buffer) => {
        if (token !== this.token) return;
        for (const packet of splitter.push(chunk)) this.sink.onVideo(packet);
      });
      child.once('close', (code) => {
        if (token !== this.token) return;
        if (code) return fail(new Error(`AirPlay receiver exited with status ${code}.`));
        for (const packet of splitter.end()) this.sink.onVideo(packet);
        this.cleanup();
        this.sink.onStatus('stopped', 'AirPlay receiver exited.');
      });
      this.sink.onStatus('live', undefined, H264_CODEC_ID);
      this.sink.onLog(`AirPlay receiver listening as "${this.receiverName}" (${bin})`);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  private cleanup(): void {
    this.token += 1;
    this.child?.kill('SIGTERM');
    this.reader?.kill('SIGTERM');
    this.child = this.reader = null;
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
  }

  async stop(): Promise<void> {
    const running = Boolean(this.child || this.reader);
    this.cleanup();
    if (running) this.sink.onStatus('stopped');
  }
}
