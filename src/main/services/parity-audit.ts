import type { DeviceInfo } from '../../shared/types';
import type { AuditHandoff } from './audit-library';
import type { AuditReport, AuditSpec } from './audit-runner';
import type { DeviceManager } from './manager';

export interface ParityAuditRequest {
  spec: AuditSpec;
  iosSpec?: AuditSpec;
  androidDeviceId?: string;
  iosDeviceId?: string;
  skipBackend?: boolean;
  saveToLibrary?: boolean;
}

export interface ParityDivergence {
  area: 'step' | 'scorecard' | 'layout';
  severity: 'error' | 'warn';
  stepName?: string;
  code: string;
  detail: string;
  android?: unknown;
  ios?: unknown;
}

export interface ParityAuditReport {
  ok: boolean;
  specName: string;
  parityScore: number;
  passed: boolean;
  divergences: ParityDivergence[];
  android: {
    device: { id: string; serial: string; name: string };
    scorecard: AuditReport['scorecard'];
    handoff: AuditHandoff | null;
    report: AuditReport;
  };
  ios: {
    device: { id: string; serial: string; name: string };
    scorecard: AuditReport['scorecard'];
    handoff: AuditHandoff | null;
    report: AuditReport;
  };
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(10, Math.round(value * 10) / 10));
}

export function compareAuditReports(
  androidReport: AuditReport,
  iosReport: AuditReport,
  meta: {
    specName: string;
    androidDevice: { id: string; serial: string; name: string };
    iosDevice: { id: string; serial: string; name: string };
    androidHandoff?: AuditHandoff | null;
    iosHandoff?: AuditHandoff | null;
  },
): ParityAuditReport {
  const divergences: ParityDivergence[] = [];
  let penalty = 0;

  const maxSteps = Math.max(androidReport.steps.length, iosReport.steps.length);
  for (let i = 0; i < maxSteps; i += 1) {
    const aStep = androidReport.steps[i];
    const iStep = iosReport.steps[i];
    const stepName = aStep?.name ?? iStep?.name ?? `step-${i + 1}`;
    if (!aStep || !iStep) {
      divergences.push({
        area: 'step',
        severity: 'error',
        stepName,
        code: 'STEP_MISSING',
        detail: `Step "${stepName}" ran on only one platform.`,
        android: aStep ? aStep.ok : 'missing',
        ios: iStep ? iStep.ok : 'missing',
      });
      penalty += 2;
      continue;
    }
    if (aStep.ok !== iStep.ok) {
      const optional = aStep.optional && iStep.optional;
      divergences.push({
        area: 'step',
        severity: optional ? 'warn' : 'error',
        stepName,
        code: optional ? 'STEP_OPTIONAL_MISMATCH' : 'STEP_PASS_MISMATCH',
        detail: `Step "${stepName}" ${aStep.ok ? 'passed on Android, failed on iOS' : 'failed on Android, passed on iOS'}.`,
        android: { ok: aStep.ok, error: aStep.error },
        ios: { ok: iStep.ok, error: iStep.error },
      });
      penalty += optional ? 0.5 : 2;
    }
  }

  const scoreDiff = Math.abs(androidReport.scorecard.overall - iosReport.scorecard.overall);
  if (scoreDiff > 1.5) {
    divergences.push({
      area: 'scorecard',
      severity: 'warn',
      code: 'OVERALL_SCORE_GAP',
      detail: `Overall score differs by ${scoreDiff.toFixed(1)} points (Android ${androidReport.scorecard.overall} vs iOS ${iosReport.scorecard.overall}).`,
      android: androidReport.scorecard.overall,
      ios: iosReport.scorecard.overall,
    });
    penalty += 1;
  }

  const aOverflow = androidReport.scorecard.counts.horizontalOverflows;
  const iOverflow = iosReport.scorecard.counts.horizontalOverflows;
  if (aOverflow !== iOverflow) {
    divergences.push({
      area: 'layout',
      severity: 'error',
      code: 'LAYOUT_OVERFLOW_MISMATCH',
      detail: `Horizontal overflow count differs (Android ${aOverflow} vs iOS ${iOverflow}).`,
      android: aOverflow,
      ios: iOverflow,
    });
    penalty += 1.5;
  }

  const parityScore = clampScore(10 - penalty);
  const passed =
    divergences.every((item) => item.severity !== 'error') &&
    androidReport.scorecard.passed &&
    iosReport.scorecard.passed;

  return {
    ok: true,
    specName: meta.specName,
    parityScore,
    passed,
    divergences,
    android: {
      device: meta.androidDevice,
      scorecard: androidReport.scorecard,
      handoff: meta.androidHandoff ?? null,
      report: androidReport,
    },
    ios: {
      device: meta.iosDevice,
      scorecard: iosReport.scorecard,
      handoff: meta.iosHandoff ?? null,
      report: iosReport,
    },
  };
}

function findPlatformDevice(
  devices: DeviceInfo[],
  platform: 'android' | 'ios',
  requestedId?: string,
): DeviceInfo {
  if (requestedId) {
    const explicit = devices.find(
      (d) =>
        d.platform === platform &&
        (d.id === requestedId || d.serial === requestedId) &&
        d.status === 'online',
    );
    if (!explicit) {
      throw new Error(`No online ${platform} device matching "${requestedId}".`);
    }
    return explicit;
  }
  const auto = devices.find((d) => d.platform === platform && !d.isDemo && d.status === 'online');
  if (!auto) {
    throw new Error(
      `Cross-platform parity audit requires both an online Android device and an online iPhone. Missing online ${platform} device.`,
    );
  }
  return auto;
}

export async function runParityAudit(
  manager: Pick<DeviceManager, 'getState' | 'selectDevice' | 'runAudit'>,
  request: ParityAuditRequest,
): Promise<ParityAuditReport> {
  const initialState = manager.getState();
  const androidDevice = findPlatformDevice(initialState.devices, 'android', request.androidDeviceId);
  const iosDevice = findPlatformDevice(initialState.devices, 'ios', request.iosDeviceId);
  const previousActiveId = initialState.activeDeviceId;
  const saveToLibrary = request.saveToLibrary ?? true;

  async function selectOnline(target: DeviceInfo): Promise<void> {
    const state = await manager.selectDevice(target.id);
    if (state.activeDeviceId !== target.id || !state.devices.some(d =>
      d.id === target.id && d.platform === target.platform && d.status === 'online')) {
      throw new Error(`Could not select the online ${target.platform} device for the parity audit.`);
    }
  }

  try {
    await selectOnline(androidDevice);
    const androidRes = await manager.runAudit(request.spec, {
      skipBackend: request.skipBackend,
      saveToLibrary,
    });

    await selectOnline(iosDevice);
    const iosRes = await manager.runAudit(request.iosSpec ?? request.spec, {
      skipBackend: true,
      saveToLibrary,
    });

    return compareAuditReports(androidRes.report, iosRes.report, {
      specName: request.spec.name,
      androidDevice: {
        id: androidDevice.id,
        serial: androidDevice.serial,
        name: androidDevice.name,
      },
      iosDevice: {
        id: iosDevice.id,
        serial: iosDevice.serial,
        name: iosDevice.name,
      },
      androidHandoff: androidRes.published?.handoff ?? null,
      iosHandoff: iosRes.published?.handoff ?? null,
    });
  } finally {
    if (previousActiveId) {
      await manager.selectDevice(previousActiveId).catch(() => undefined);
    }
  }
}
