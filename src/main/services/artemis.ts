import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, openSync, closeSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  ArtemisActiveTask,
  ArtemisDaemonStatus,
  ArtemisExplorerMode,
  ArtemisProfile,
  ArtemisRunRequest,
  ArtemisRunResponse,
  ArtemisSessionSummary,
  ArtemisTaskStep,
  ArtemisVerificationLevel,
} from '../../shared/types';

export const DEFAULT_ARTEMIS_URL = 'http://127.0.0.1:8000';

function resolveDefaultArtemisDir(): string {
  const candidates = [
    join(homedir(), 'artemis'),
    join(homedir(), 'Projects', 'artemis'),
    '/Volumes/XS1000/Work/artemis',
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export const DEFAULT_ARTEMIS_DIR = resolveDefaultArtemisDir();

export interface ArtemisClientOptions {
  baseUrl?: string;
  repoDir?: string;
  fetchImpl?: typeof fetch;
}

function asProfile(value: unknown): ArtemisProfile | null {
  return value === 'flash' || value === 'pro' ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function formatStepLabel(raw: Record<string, unknown>, index: number): ArtemisTaskStep {
  const actionTaken = asRecord(raw.action_taken);
  const stepType = asString(raw.step_type);
  const actionName =
    asString(actionTaken?.action) ??
    asString(actionTaken?.tool) ??
    asString(raw.action) ??
    asString(raw.name) ??
    stepType ??
    `Step ${index + 1}`;

  const target =
    asString(actionTaken?.target_text) ??
    asString(actionTaken?.text) ??
    asString(actionTaken?.package_name) ??
    asString(actionTaken?.target_description) ??
    asString(raw.operator_raw_thinking);

  const label = target ? `${actionName}: ${target.slice(0, 90)}` : actionName;
  const execResult = asRecord(raw.last_execution_result);
  const status = asString(execResult?.status) ?? asString(raw.status) ?? undefined;
  const detail = asString(execResult?.error) ?? asString(execResult?.message) ?? undefined;
  const timestamp = typeof raw.timestamp === 'number' ? raw.timestamp : undefined;

  return {
    index: typeof raw.step_number === 'number' ? raw.step_number : index + 1,
    label: label.slice(0, 120),
    ...(detail ? { detail: detail.slice(0, 200) } : {}),
    ...(status ? { status } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
}

/**
 * On-demand client for the local Google ARTEMIS daemon (`127.0.0.1:8000`).
 *
 * PhoneExplorer keeps ARTEMIS stopped at zero RAM until explicitly started or
 * invoked, and cleans up any daemon process it spawned on shutdown.
 */
export class ArtemisClient {
  readonly baseUrl: string;
  readonly repoDir: string;
  private readonly fetchImpl: typeof fetch;
  private ownedChild: ChildProcess | null = null;
  private starting: Promise<ArtemisDaemonStatus> | null = null;

  constructor(options: ArtemisClientOptions = {}) {
    this.baseUrl = (
      options.baseUrl ??
      process.env.PHONEEXPLORER_ARTEMIS_URL ??
      DEFAULT_ARTEMIS_URL
    ).replace(/\/$/, '');
    this.repoDir = options.repoDir ?? process.env.PHONEEXPLORER_ARTEMIS_DIR ?? DEFAULT_ARTEMIS_DIR;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get pythonPath(): string {
    return join(this.repoDir, '.venv', 'bin', 'python');
  }

  get artemisCliPath(): string {
    return join(this.repoDir, '.venv', 'bin', 'artemis');
  }

  isInstalled(): boolean {
    return existsSync(this.pythonPath);
  }

  async getStatus(): Promise<ArtemisDaemonStatus> {
    const installed = this.isInstalled();
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/status`, {
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) {
        return this.offlineStatus(installed, `ARTEMIS returned HTTP ${response.status}`);
      }
      const statusPayload = (await response.json()) as Record<string, unknown>;
      const configuredProviders = await this.fetchConfiguredProviders();
      const rawTasks = Array.isArray(statusPayload.active_tasks) ? statusPayload.active_tasks : [];
      const activeTasks: ArtemisActiveTask[] = rawTasks
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Record<string, unknown> => entry !== null)
        .map((entry) => ({
          deviceId: asString(entry.device_id),
          sessionId: asString(entry.session_id),
          goal: asString(entry.goal),
          pid: typeof entry.pid === 'number' ? entry.pid : null,
          ingress: asString(entry.ingress),
        }));

      const modelInfo = asRecord(statusPayload.model_info);
      const activeProvider = asString(modelInfo?.provider);
      const activeModel = asString(modelInfo?.id);
      if (activeProvider && !configuredProviders.includes(activeProvider)) {
        configuredProviders.push(activeModel ? `${activeProvider}:${activeModel}` : activeProvider);
      }
      const status = asString(statusPayload.status) ?? 'idle';
      return {
        installed,
        repoDir: this.repoDir,
        baseUrl: this.baseUrl,
        reachable: true,
        ownedByPhoneExplorer: Boolean(this.ownedChild && this.ownedChild.exitCode === null),
        status,
        running: status === 'running' || status === 'paused' || activeTasks.length > 0,
        goal: asString(statusPayload.goal),
        sessionId: asString(statusPayload.session_id),
        profile: asProfile(modelInfo?.profile),
        activeTasks,
        configuredProviders,
        helper: null,
      };
    } catch (error) {
      return this.offlineStatus(
        installed,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async startDaemon(): Promise<ArtemisDaemonStatus> {
    if (this.starting) return await this.starting;
    this.starting = this.startDaemonInternal();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async startDaemonInternal(): Promise<ArtemisDaemonStatus> {
    const current = await this.getStatus();
    if (current.reachable) return current;

    if (!this.isInstalled()) {
      throw new Error(
        `ARTEMIS is not installed at ${this.repoDir}. Clone google/artemis and run uv sync first.`,
      );
    }

    const url = new URL(this.baseUrl);
    const host = url.hostname || '127.0.0.1';
    const port = url.port || (url.protocol === 'https:' ? '443' : '8000');

    const tracesDir = join(this.repoDir, 'traces');
    mkdirSync(tracesDir, { recursive: true });
    const logFd = openSync(join(tracesDir, 'daemon.log'), 'a');

    let child: ChildProcess;
    try {
      child = spawn(
        this.pythonPath,
        ['-m', 'apps.admin_console.server', '--host', host, '--port', port],
        {
          cwd: this.repoDir,
          stdio: ['ignore', logFd, logFd],
        },
      );
    } finally {
      closeSync(logFd);
    }

    this.ownedChild = child;
    let exitedError: string | null = null;
    child.once('exit', (code, signal) => {
      if (this.ownedChild === child) this.ownedChild = null;
      if (code && code !== 0) {
        exitedError = `ARTEMIS daemon exited with code ${code}${signal ? ` (${signal})` : ''}. Check traces/daemon.log.`;
      }
    });
    child.once('error', (error) => {
      if (this.ownedChild === child) this.ownedChild = null;
      exitedError = error.message;
    });

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (exitedError) throw new Error(exitedError);
      const status = await this.getStatus();
      if (status.reachable) return status;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    await this.stopDaemon();
    throw new Error('ARTEMIS daemon did not become reachable within 20 seconds.');
  }

  async stopDaemon(): Promise<{ stopped: boolean }> {
    const child = this.ownedChild;
    if (child && child.exitCode === null) {
      this.ownedChild = null;
      child.kill('SIGTERM');
      const deadline = Date.now() + 5_000;
      while (child.exitCode === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      if (child.exitCode === null) child.kill('SIGKILL');
      return { stopped: true };
    }

    const current = await this.getStatus();
    if (!current.reachable || !existsSync(this.artemisCliPath)) {
      return { stopped: false };
    }

    await new Promise<void>((resolve, reject) => {
      execFile(
        this.artemisCliPath,
        ['server', 'stop'],
        { cwd: this.repoDir, timeout: 15_000 },
        (error, _stdout, stderr) => {
          if (error) reject(new Error(stderr.trim() || error.message));
          else resolve();
        },
      );
    });
    return { stopped: true };
  }

  async installHelper(serial: string): Promise<{ ok: boolean; output: string }> {
    if (!existsSync(this.artemisCliPath)) {
      throw new Error(`ARTEMIS CLI not found at ${this.artemisCliPath}.`);
    }
    return await new Promise<{ ok: boolean; output: string }>((resolve, reject) => {
      execFile(
        this.artemisCliPath,
        ['helper', 'install', '--serial', serial],
        { cwd: this.repoDir, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const output = `${stdout}\n${stderr}`.trim();
          if (error) reject(new Error(output || error.message));
          else resolve({ ok: true, output });
        },
      );
    });
  }

  async runTask(
    input: ArtemisRunRequest & {
      deviceSerial: string;
      verificationLevel?: ArtemisVerificationLevel;
      explorerMode?: ArtemisExplorerMode;
    },
  ): Promise<ArtemisRunResponse> {
    const goal = input.goal.trim();
    if (!goal) throw new Error('An ARTEMIS goal is required.');
    const profile: ArtemisProfile = input.profile === 'pro' ? 'pro' : 'flash';

    const body: Record<string, unknown> = {
      goal,
      profile,
      device_serial: input.deviceSerial,
      ingress: 'phoneexplorer',
    };
    if (input.verificationLevel) body.verification_level = input.verificationLevel;
    if (input.explorerMode) body.explorer_mode = input.explorerMode;

    const response = await this.fetchImpl(`${this.baseUrl}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });

    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const detail = asString(payload.detail) ?? asString(payload.error) ?? `ARTEMIS HTTP ${response.status}`;
      return {
        ok: false,
        status: response.status === 409 ? 'locked' : 'error',
        sessionId: null,
        goal,
        profile,
        deviceSerial: input.deviceSerial,
        error: detail,
      };
    }

    const status = asString(payload.status) ?? 'queued';
    if (status === 'rejected') {
      return {
        ok: false,
        status: 'rejected',
        sessionId: null,
        goal,
        profile,
        deviceSerial: input.deviceSerial,
        error: asString(payload.error) ?? 'ARTEMIS rejected the task.',
      };
    }

    const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    const firstTask = asRecord(tasks[0]);
    return {
      ok: true,
      status: asString(firstTask?.status) ?? status,
      sessionId: asString(firstTask?.session_id),
      goal: asString(firstTask?.goal) ?? goal,
      profile: asProfile(firstTask?.profile) ?? profile,
      deviceSerial: asString(firstTask?.device_serial) ?? input.deviceSerial,
    };
  }

  async stopTask(options: {
    sessionId?: string;
    deviceId?: string;
    all?: boolean;
  } = {}): Promise<{ ok: boolean; status: string; sessionId?: string | null }> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        session_id: options.sessionId ?? null,
        device_id: options.deviceId ?? null,
        all: Boolean(options.all),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      throw new Error(asString(payload.detail) ?? `ARTEMIS stop failed (${response.status})`);
    }
    return {
      ok: true,
      status: asString(payload.status) ?? 'stopped',
      sessionId: asString(payload.session_id),
    };
  }

  async getSession(sessionId: string): Promise<ArtemisSessionSummary> {
    const encoded = encodeURIComponent(sessionId);
    const [sessionRes, stepsRes] = await Promise.all([
      this.fetchImpl(`${this.baseUrl}/api/sessions/${encoded}`, {
        signal: AbortSignal.timeout(5_000),
      }),
      this.fetchImpl(`${this.baseUrl}/api/sessions/${encoded}/steps`, {
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null),
    ]);

    if (!sessionRes.ok) {
      const err = (await sessionRes.json().catch(() => ({}))) as Record<string, unknown>;
      throw new Error(asString(err.detail) ?? `Session ${sessionId} not found`);
    }

    const row = (await sessionRes.json()) as Record<string, unknown>;
    let steps: ArtemisTaskStep[] = [];
    if (stepsRes && stepsRes.ok) {
      const rawSteps = (await stepsRes.json().catch(() => [])) as unknown;
      if (Array.isArray(rawSteps)) {
        steps = rawSteps
          .map((item) => asRecord(item))
          .filter((item): item is Record<string, unknown> => item !== null)
          .map((item, idx) => formatStepLabel(item, idx));
      }
    }

    const status = asString(row.status) ?? 'unknown';
    return {
      ok: status !== 'failed' && status !== 'error',
      sessionId: asString(row.session_id) ?? sessionId,
      status,
      goal: asString(row.goal),
      profile: asProfile(row.profile),
      deviceSerial: asString(row.device_id) ?? asString(row.device_serial),
      stepCount: steps.length,
      steps,
      finalResponse: asString(row.final_response) ?? asString(row.summary) ?? null,
      error: asString(row.error_message) ?? asString(row.error) ?? null,
    };
  }

  dispose(): void {
    const child = this.ownedChild;
    this.ownedChild = null;
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
    }
  }

  private offlineStatus(installed: boolean, error?: string): ArtemisDaemonStatus {
    return {
      installed,
      repoDir: this.repoDir,
      baseUrl: this.baseUrl,
      reachable: false,
      ownedByPhoneExplorer: false,
      status: 'offline',
      running: false,
      goal: null,
      sessionId: null,
      profile: null,
      activeTasks: [],
      configuredProviders: [],
      helper: null,
      error,
    };
  }

  private async fetchConfiguredProviders(): Promise<string[]> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/system/credentials`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) return [];
      const payload = (await response.json()) as {
        providers?: Array<{ name?: unknown; configured?: unknown }>;
      };
      if (!Array.isArray(payload.providers)) return [];
      const names = payload.providers
        .filter((item) => item?.configured === true && typeof item?.name === 'string')
        .map((item) => String(item.name));
      return [...new Set(names)];
    } catch {
      return [];
    }
  }
}
