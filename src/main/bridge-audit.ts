import type {
  ArtemisExplorerMode,
  ArtemisProfile,
  ArtemisVerificationLevel,
  SafetyMode,
  VisionProvider,
} from '../shared/types';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { BridgeRequestError } from './bridge-errors';
import { defaultArtefactRoot } from './services/audit-library';
import type { AuditSpec } from './services/audit-runner';
import type { DeviceManager } from './services/manager';

export const AUDIT_GET_PATHS = new Set([
  '/v1/audit/latest',
  '/v1/audit/list',
  '/v1/vision/status',
  '/v1/artemis/status',
  '/v1/artemis/session',
]);

export const AUDIT_POST_PATHS = new Set([
  '/v1/cdp/targets',
  '/v1/cdp/inspect',
  '/v1/audit/run',
  '/v1/audit/parity',
  '/v1/vision/ground',
  '/v1/artemis/daemon/start',
  '/v1/artemis/daemon/stop',
  '/v1/artemis/helper/install',
  '/v1/artemis/run',
  '/v1/artemis/stop',
]);

function text(value: unknown, field: string, max = 500): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BridgeRequestError(`${field} must be a non-empty string.`);
  }
  return value.trim().slice(0, max);
}

function optionalText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

function optionalNumber(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new BridgeRequestError(`${field} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function optionalBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new BridgeRequestError(`${field} must be a boolean.`);
  return value;
}

function canonicalizePath(targetPath: string): string {
  let current = resolve(targetPath);
  const missing: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    missing.unshift(current.slice(parent.length).replace(/^[/\\]+/, ''));
    current = parent;
  }
  const realBase = existsSync(current) ? realpathSync(current) : current;
  return missing.length > 0 ? join(realBase, ...missing) : realBase;
}

export function validateBridgeOutputDir(
  rawDir: string | undefined,
  allowedRoots: string[] = [tmpdir(), defaultArtefactRoot()],
): string | undefined {
  if (!rawDir) return undefined;
  const canonicalTarget = canonicalizePath(rawDir);
  const insideAllowed = allowedRoots.some((root) => {
    const canonicalRoot = canonicalizePath(root);
    const rel = relative(canonicalRoot, canonicalTarget);
    return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel));
  });
  if (!insideAllowed) {
    throw new BridgeRequestError(
      'outputDir must be inside the system temp directory or the PhoneExplorer Artefacts folder.',
    );
  }
  return canonicalTarget;
}

function bridgeSpec(spec: unknown, allowBackend: boolean, skipBackend: boolean): AuditSpec {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new BridgeRequestError('spec must be an AuditSpec object.');
  }
  const typedSpec = spec as AuditSpec;
  if (typeof typedSpec.name !== 'string' || !Array.isArray(typedSpec.steps)) {
    throw new BridgeRequestError('spec must include name and steps array.');
  }
  const hasBackendCommand =
    Array.isArray(typedSpec.backendCommand) && typedSpec.backendCommand.length > 0;
  if (hasBackendCommand && !skipBackend && !allowBackend) {
    throw new BridgeRequestError(
      'spec.backendCommand is disabled over the MCP bridge by default. Pass skipBackend: true or set PHONEEXPLORER_ALLOW_AUDIT_BACKEND=1.',
    );
  }
  return allowBackend
    ? typedSpec
    : { ...typedSpec, backendCommand: undefined };
}

export function createAuditRoutes(manager: DeviceManager) {
  return {
    async handleGet(path: string, url: URL): Promise<Record<string, unknown>> {
      if (path === '/v1/audit/latest') {
        const spec = url.searchParams.get('spec')?.trim() || undefined;
        return { handoff: await manager.latestAuditArtefact(spec) };
      }
      if (path === '/v1/audit/list') {
        const raw = url.searchParams.get('limit');
        const parsed = raw ? Number(raw) : 20;
        const limit = Number.isFinite(parsed) ? Math.max(1, Math.min(100, Math.round(parsed))) : 20;
        return { audits: await manager.listAuditArtefacts(limit) };
      }
      if (path === '/v1/vision/status') {
        return { ...(await manager.visionGroundStatus()) };
      }
      if (path === '/v1/artemis/status') {
        return { ...(await manager.artemisStatus()) };
      }
      if (path === '/v1/artemis/session') {
        const id = url.searchParams.get('id')?.trim() ?? '';
        if (!id) {
          throw new BridgeRequestError('id query parameter is required.');
        }
        return (await manager.artemisSession(id)) as unknown as Record<string, unknown>;
      }
      throw new BridgeRequestError(`Unknown audit GET route: ${path}`, 404);
    },

    async handlePost(path: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
      const targetDevice = optionalText(input.deviceId, 200);
      if (path === '/v1/cdp/targets') {
        await manager.resolveTargetDevice(targetDevice);
        return { ...(await manager.cdpTargets({ socket: optionalText(input.socket, 200) })) };
      }
      if (path === '/v1/cdp/inspect') {
        await manager.resolveTargetDevice(targetDevice);
        return {
          ...(await manager.cdpInspect({
            urlFilter: optionalText(input.urlFilter, 300),
            socket: optionalText(input.socket, 200),
            targetId: optionalText(input.targetId, 200),
            expression: typeof input.expression === 'string' && input.expression.trim()
              ? input.expression.slice(0, 8000)
              : undefined,
            observeMs: optionalNumber(input.observeMs, 'observeMs', 0, 15_000),
          })),
        };
      }
      if (path === '/v1/audit/run') {
        const allowBackend = process.env.PHONEEXPLORER_ALLOW_AUDIT_BACKEND === '1';
        const skipBackend = optionalBoolean(input.skipBackend, 'skipBackend', false);
        const safeSpec = bridgeSpec(input.spec, allowBackend, skipBackend);
        const allowedRoots = [tmpdir(), defaultArtefactRoot()];
        if (typeof manager.getArtefactsFolder === 'function') {
          allowedRoots.push(await manager.getArtefactsFolder());
        }
        const outputDir = validateBridgeOutputDir(optionalText(input.outputDir, 500), allowedRoots);
        if (targetDevice) await manager.resolveTargetDevice(targetDevice);
        const rawLoop =
          input.loop && typeof input.loop === 'object' && !Array.isArray(input.loop)
            ? (input.loop as Record<string, unknown>)
            : undefined;
        const res = await manager.runAudit(safeSpec, {
          outputDir,
          skipBackend: allowBackend ? skipBackend : true,
          saveToLibrary: optionalBoolean(input.saveToLibrary, 'saveToLibrary', true),
          loop: rawLoop
            ? {
                enabled: optionalBoolean(rawLoop.enabled, 'loop.enabled', true),
                targetScore: optionalNumber(rawLoop.targetScore, 'loop.targetScore', 1, 10),
                maxRuns: optionalNumber(rawLoop.maxRuns, 'loop.maxRuns', 1, 20),
                delayMs: optionalNumber(rawLoop.delayMs, 'loop.delayMs', 0, 300_000),
                plateauRuns: optionalNumber(rawLoop.plateauRuns, 'loop.plateauRuns', 1, 10),
              }
            : undefined,
        });
        return {
          report: res.report,
          loop: res.loop,
          handoff: res.published?.handoff ?? null,
        };
      }
      if (path === '/v1/audit/parity') {
        const allowBackend = process.env.PHONEEXPLORER_ALLOW_AUDIT_BACKEND === '1';
        const skipBackend = optionalBoolean(input.skipBackend, 'skipBackend', false);
        const safeSpec = bridgeSpec(input.spec, allowBackend, skipBackend);
        const iosSpec = input.iosSpec === undefined
          ? undefined
          : bridgeSpec(input.iosSpec, allowBackend, skipBackend);
        return (await manager.runParityAudit({
          spec: safeSpec,
          iosSpec,
          androidDeviceId: optionalText(input.androidDeviceId, 200),
          iosDeviceId: optionalText(input.iosDeviceId, 200),
          skipBackend: !allowBackend || skipBackend,
          saveToLibrary: optionalBoolean(input.saveToLibrary, 'saveToLibrary', true),
        })) as unknown as Record<string, unknown>;
      }
      if (path === '/v1/vision/ground') {
        await manager.resolveTargetDevice(targetDevice);
        const rawMode = optionalText(input.safetyMode, 20);
        const safetyMode =
          rawMode === 'ask' || rawMode === 'auto' || rawMode === 'always'
            ? (rawMode as SafetyMode)
            : undefined;
        const rawProvider = optionalText(input.provider, 40);
        const provider =
          rawProvider === 'ollama' ||
          rawProvider === 'openai-compatible' ||
          rawProvider === 'manina-locate'
            ? (rawProvider as VisionProvider)
            : undefined;
        return (await manager.visionGround({
          goal: text(input.goal, 'goal', 300),
          execute: optionalBoolean(input.execute, 'execute', false),
          minConfidence: optionalNumber(input.minConfidence, 'minConfidence', 0, 1),
          allowDestructive: optionalBoolean(input.allowDestructive, 'allowDestructive', false),
          confirmMoney: optionalBoolean(input.confirmMoney, 'confirmMoney', false),
          safetyMode,
          provider,
          apiUrl: optionalText(input.apiUrl, 500),
          apiKey: optionalText(input.apiKey, 500),
          model: optionalText(input.model, 120),
          includeImage: optionalBoolean(input.includeImage, 'includeImage', true),
        })) as unknown as Record<string, unknown>;
      }
      if (path === '/v1/artemis/daemon/start') {
        return { ...(await manager.artemisStartDaemon()) };
      }
      if (path === '/v1/artemis/daemon/stop') {
        return { ...(await manager.artemisStopDaemon()) };
      }
      if (path === '/v1/artemis/helper/install') {
        return { helper: await manager.artemisInstallHelper() };
      }
      if (path === '/v1/artemis/run') {
        const rawProfile = typeof input.profile === 'string' ? input.profile.trim().toLowerCase() : 'flash';
        if (rawProfile !== 'flash' && rawProfile !== 'pro') {
          throw new BridgeRequestError('profile must be flash or pro.');
        }
        const rawVerif = optionalText(input.verificationLevel, 20)?.toLowerCase();
        if (rawVerif && !['off', 'final', 'checkpoints', 'strict'].includes(rawVerif)) {
          throw new BridgeRequestError('verificationLevel must be off, final, checkpoints, or strict.');
        }
        const rawExplorer = optionalText(input.explorerMode, 20)?.toLowerCase();
        if (rawExplorer && !['flash', 'pro', 'ultra'].includes(rawExplorer)) {
          throw new BridgeRequestError('explorerMode must be flash, pro, or ultra.');
        }
        await manager.resolveTargetDevice(targetDevice);
        return (await manager.artemisRun({
          goal: text(input.goal, 'goal', 500),
          profile: rawProfile as ArtemisProfile,
          verificationLevel: rawVerif as ArtemisVerificationLevel | undefined,
          explorerMode: rawExplorer as ArtemisExplorerMode | undefined,
        })) as unknown as Record<string, unknown>;
      }
      if (path === '/v1/artemis/stop') {
        return (await manager.artemisStop(optionalText(input.sessionId, 200))) as unknown as Record<string, unknown>;
      }
      throw new BridgeRequestError(`Unknown audit POST route: ${path}`, 404);
    },
  };
}
