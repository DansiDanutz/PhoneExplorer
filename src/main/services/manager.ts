import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { app, dialog, nativeImage, shell, type BrowserWindow } from 'electron';
import QRCode from 'qrcode';
import {
  APP_CATEGORIES,
  CATALOG,
  CATALOG_BY_ID,
  findAppByPackage,
  storeLink,
} from '../../shared/catalog';
import {
  ActivityItem,
  ActivityLevel,
  AirPlayStatus,
  AppState,
  ArtefactDocument,
  ArtefactInput,
  ArtemisDaemonStatus,
  ArtemisHelperStatus,
  ArtemisRunRequest,
  ArtemisRunResponse,
  ArtemisSessionSummary,
  BleHidStatus,
  CatalogApp,
  ControlEngine,
  DeviceInfo,
  Esp32DeviceConfig,
  FramePayload,
  InstallProgress,
  InstalledApp,
  KeyAction,
  LayaCandidate,
  LayaChoice,
  LocalVisionStatus,
  OcrBox,
  PhonePlatform,
  PhoneUiNode,
  QrPayload,
  RecordingResult,
  RecordingStart,
  RemoteBridgeStatus,
  SafetyMode,
  ServerEvent,
  Screenshot,
  ScreenshotRequest,
  Settings,
  ToolStatus,
  VisionGroundRequest,
  VisionGroundResult,
} from '../../shared/types';
import type { MirrorController } from '../mirror-ipc';
import {
  BUILTIN_PHONE_MODELS,
  DEFAULT_ANDROID_MODEL_ID,
  DEFAULT_IOS_MODEL_ID,
  defaultPhoneModel,
  makeCustomModel,
} from '../../shared/phone-models';
import type { NewPhoneModel, PhoneModel } from '../../shared/types';
import { AdbClient, AdbError, parseWmSize, prettyPackageName } from './adb';
import { ArtemisClient } from './artemis';
import { ArtemisHelperClient } from './artemis-helper';
import {
  listPublishedAudits,
  loadLatestPublishedAudit,
  publishAuditToLibrary,
  type AuditHandoff,
  type PublishedAuditArtefact,
} from './audit-library';
import {
  runAuditLoop,
  runAuditSpec,
  type AuditLoopOptions,
  type AuditLoopSummary,
  type AuditReport,
  type AuditRuntime,
  type AuditSpec,
} from './audit-runner';
import {
  connectAndroidCdp,
  listAndroidCdpTargets,
  type CdpAdbTransport,
} from './cdp-bridge';
import { ScrcpyControl } from './scrcpy-control';
import { DemoDevice, DEMO_HEIGHT, DEMO_WIDTH } from './demo';
import {
  ESP32_DEFAULT_CONTROL_PORT,
  ESP32_DEFAULT_VIDEO_PORT,
  Esp32HidClient,
} from './esp32-ios';
import { IosBridge } from './ios';
import { LayaClient } from './laya';
import { MacosBleHidService } from './macos-ble-hid';
import { OcrService } from './ocr';
import { ActionSafetyGuard } from './safety-guard';
import { LocalVisionGrounder } from './vision-grounder';
import {
  runParityAudit,
  type ParityAuditReport,
  type ParityAuditRequest,
} from './parity-audit';
import { BridgeRequestError } from '../bridge-errors';
import { RemoteBridgeService } from './remote-bridge';

const DEFAULT_SETTINGS: Settings = {
  fps: 5,
  quality: 78,
  autoPreview: true,
  adbPath: '',
  demoPlatform: 'android',
  reduceMotion: false,
  invertScroll: false,
  libraryRetentionDays: 0,
  customModels: [],
  defaultAndroidModelId: DEFAULT_ANDROID_MODEL_ID,
  defaultIosModelId: DEFAULT_IOS_MODEL_ID,
  androidInputMode: 'uhid',
  safetyMode: 'auto',
  visionProvider: 'ollama',
  visionApiUrl: '',
  esp32Devices: [],
  airplayReceiverPath: '',
};

const KEYCODES: Record<KeyAction, number> = {
  home: 3,
  back: 4,
  recents: 187,
  power: 26,
  wake: 224,
  volume_up: 24,
  volume_down: 25,
};

interface StoredScreenshot {
  id: string;
  createdAt: number;
  width: number;
  height: number;
  deviceName: string;
  platform: PhonePlatform | null;
  caption?: string;
  group?: string;
}

interface ScreenshotIndex {
  version: 1;
  items: StoredScreenshot[];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function artefactHtml(input: ArtefactInput, createdAt: number): string {
  const date = new Date(createdAt).toLocaleString(undefined, {
    dateStyle: 'long',
    timeStyle: 'short',
  });
  const pages = input.sections
    .map(
      (section, index) => `<section class="page shot">
        <header class="page-head">
          <span class="eyebrow">${String(index + 1).padStart(2, '0')} / ${String(input.sections.length).padStart(2, '0')}</span>
          <span class="brand">PHONEEXPLORER · ARTEFACTS</span>
        </header>
        <h2>${escapeHtml(section.title)}</h2>
        <p class="lede">${escapeHtml(section.description)}</p>
        <figure><img src="${section.image}" alt="${escapeHtml(section.title)}"/></figure>
        <footer class="page-foot"><span>${escapeHtml(input.deviceName)}</span><span>${escapeHtml(date)}</span></footer>
      </section>`,
    )
    .join('');
  const cover = `<section class="page cover">
    <div class="cover-mark">OA</div>
    <div class="eyebrow">APP UNDERSTANDING · WALKTHROUGH</div>
    <h1>${escapeHtml(input.title)}</h1>
    <p class="cover-sub">${escapeHtml(input.subtitle)}</p>
    <dl>
      <div><dt>Device</dt><dd>${escapeHtml(input.deviceName)}</dd></div>
      <div><dt>Captured</dt><dd>${escapeHtml(date)}</dd></div>
      <div><dt>Views</dt><dd>${input.sections.length}</dd></div>
    </dl>
    <p class="cover-note">Every view was opened, captured and described automatically. The pattern follows Paper.app's structured design snapshots, inspected with REA. Screenshots also live in the Library.</p>
  </section>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escapeHtml(input.title)}</title>
<style>
  :root { color-scheme: light; --ink:#16181c; --muted:#6d706f; --line:#d9d4c8; --paper:#fffdf8; --accent:#c8ff3d; }
  * { box-sizing:border-box; }
  html,body { margin:0; background:#dedbd2; color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif; }
  .page { width:210mm; min-height:297mm; padding:22mm 20mm 18mm; margin:0 auto 16mm; background:var(--paper); position:relative; page-break-after:always; box-shadow:0 12px 40px rgba(20,22,25,.12); }
  .page:last-child { page-break-after:auto; }
  .cover { display:flex; flex-direction:column; justify-content:space-between; background:#101318; color:#f8f7f1; }
  .cover-mark { width:54px; height:54px; display:grid; place-items:center; border:1px solid rgba(200,255,61,.5); border-radius:15px; color:var(--accent); font-weight:800; letter-spacing:-.06em; }
  .eyebrow { font-size:9px; letter-spacing:.18em; color:var(--muted); font-weight:700; }
  .cover .eyebrow { color:rgba(255,255,255,.52); }
  h1 { font-family:Georgia,"Times New Roman",serif; font-size:44px; line-height:1.02; letter-spacing:-.035em; margin:0 0 18px; max-width:13ch; font-weight:500; }
  h2 { font-family:Georgia,"Times New Roman",serif; font-size:27px; letter-spacing:-.025em; margin:10mm 0 2.5mm; font-weight:500; }
  .cover-sub { font-size:15px; line-height:1.55; color:rgba(255,255,255,.7); max-width:52ch; margin:0; }
  dl { display:grid; grid-template-columns:repeat(3,1fr); gap:8mm; border-top:1px solid rgba(255,255,255,.14); padding-top:6mm; margin:0; }
  dt { font-size:8px; letter-spacing:.16em; color:rgba(255,255,255,.45); text-transform:uppercase; margin-bottom:5px; }
  dd { margin:0; font-size:12px; color:#fff; }
  .cover-note { font-size:10px; color:rgba(255,255,255,.42); max-width:50ch; line-height:1.5; margin:0; }
  .page-head,.page-foot { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:8px; letter-spacing:.13em; color:var(--muted); }
  .brand { font-weight:700; }
  .lede { font-size:11.5px; line-height:1.6; color:#545854; max-width:68ch; margin:0 0 6mm; }
  figure { margin:0; border:1px solid var(--line); background:#f4f1e9; padding:3mm; }
  figure img { display:block; width:100%; max-height:156mm; object-fit:contain; object-position:top center; }
  .page-foot { position:absolute; left:20mm; right:20mm; bottom:12mm; border-top:1px solid var(--line); padding-top:3mm; }
  @media print { html,body { background:#fff; } .page { margin:0; box-shadow:none; } }
</style>
</head>
<body>${cover}${pages}</body>
</html>`;
}

/** Input actions that throw on failure, for agent automation. */
export interface AutomationInput {
  tap(nx: number, ny: number): Promise<void>;
  longPress(nx: number, ny: number, durationMs?: number): Promise<void>;
  swipe(x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<void>;
  press(key: KeyAction): Promise<void>;
  typeText(text: string): Promise<void>;
  openApp(packageId: string): Promise<void>;
}

export interface ManagerOptions {
  dataDir: string;
  version: string;
  getWindow: () => BrowserWindow | null;
  broadcast: (event: ServerEvent) => void;
  demoOnly?: boolean;
}

function resolveFfmpegBinary(): string {
  const env = process.env.PHONEEXPLORER_FFMPEG?.trim();
  if (env && existsSync(env)) return env;
  for (const candidate of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) {
    if (existsSync(candidate)) return candidate;
  }
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return 'ffmpeg';
}

function dayFolder(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

const RETENTION_CHOICES = [0, 7, 30, 90, 365];

function sanitizeRetentionDays(value: unknown): number {
  const days = Number(value);
  return RETENTION_CHOICES.includes(days) ? days : 0;
}

export class DeviceManager {
  private readonly adb: AdbClient;
  private readonly ios = new IosBridge();
  private readonly laya = new LayaClient();
  private readonly ocr = new OcrService();
  private readonly demos: Record<PhonePlatform, DemoDevice> = {
    android: new DemoDevice('android', defaultPhoneModel('android')),
    ios: new DemoDevice('ios', defaultPhoneModel('ios')),
  };

  private devices: DeviceInfo[] = [];
  private activeId: string | null = null;
  private installed: InstalledApp[] = [];
  private activity: ActivityItem[] = [];
  private previewActive = false;
  private previewSeq = 0;
  private lastFrameAt: number | null = null;
  private frameSize: { width: number; height: number } | null = null;
  private installs: Record<string, InstallProgress> = {};
  private tools: ToolStatus[] = [];
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private qr: QrPayload | null = null;

  private engineTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private installedTimer: NodeJS.Timeout | null = null;
  private installWatch: NodeJS.Timeout | null = null;
  private realBusy = false;
  private installedBusy = false;
  private installedSignature = '';
  private realErrors = 0;
  private lastDemoHash = '';
  private lastMinute = '';
  private lastInstallEmit = new Map<string, number>();
  private activitySeq = 0;
  private lastDeviceSignature = '';
  private pendingInstall: { deviceId: string; appId: string; startedAt: number } | null = null;
  private iosPointSizes = new Map<string, { width: number; height: number }>();
  private androidControl: ScrcpyControl | null = null;
  private controlAttemptSerial: string | null = null;
  private demoGestureNotices = new Map<string, number>();
  private screenshotRoot: string | null = null;
  private artefactRoot: string | null = null;
  private recordingRoot: string | null = null;
  private phoneRecording: {
    child: ChildProcess;
    serial: string;
    remote: string;
    local: string;
    startedAt: number;
    timer: NodeJS.Timeout;
    shots: Screenshot[];
    tickBusy: boolean;
  } | null = null;
  private scrollBusy = false;
  private pendingScroll: { nx: number; ny: number; deltaX: number; deltaY: number } | null = null;
  private readonly visionGrounder = new LocalVisionGrounder();
  private readonly visionGuards = new Map<string, ActionSafetyGuard>();
  private visionQueue = Promise.resolve();
  private readonly artemis = new ArtemisClient();
  private readonly artemisHelper: ArtemisHelperClient;
  private readonly artemisBusySerials = new Set<string>();
  private bleBinding: { phone: string; central: string } | null = null;
  private readonly bleHid = new MacosBleHidService({
    onSubscriberChange: () => {
      this.bleBinding = null;
      if (this.engineTimer) void this.refreshDevices().catch(error => this.log('warn', 'BLE refresh failed', messageOf(error)));
    },
    onLog: (line) => this.log('info', 'BLE HID', line),
  });
  private readonly esp32Clients = new Map<string, Esp32HidClient>();
  private readonly remoteBridge = new RemoteBridgeService();
  private mirrorController: MirrorController | null = null;
  private readonly thumbnailCache = new Map<string, { width: number; height: number; thumbnail: string }>();
  private indexQueue: Promise<void> = Promise.resolve();

  constructor(private readonly options: ManagerOptions) {
    this.adb = new AdbClient(() => this.settings.adbPath);
    this.artemisHelper = new ArtemisHelperClient(this.adb);
  }

  setMirrorController(controller: MirrorController | null): void {
    this.mirrorController = controller;
  }

  getBleHidService(): MacosBleHidService {
    return this.bleHid;
  }

  getIosBridge(): IosBridge {
    return this.ios;
  }

  async init(): Promise<void> {
    await this.loadSettings();
    // Apply persisted demo models before discovery builds the device list.
    this.applyDefaultModels();
    // The adb client resolves its binary at construction time; re-resolve now
    // that persisted settings (including a custom path) are available.
    this.adb.refreshPath();
    this.detectTools();
    await this.refreshDevices({ initial: true });
    this.syncControlSession();
    this.log('info', 'PhoneExplorer ready. Looking for devices…');
    if (!this.activeId) {
      await this.selectDevice(`demo-${this.settings.demoPlatform}`);
    }
    this.emitState();
    for (const timer of [this.engineTimer, this.pollTimer, this.installedTimer]) {
      if (timer) clearInterval(timer);
    }
    this.engineTimer = setInterval(() => void this.engineTick(), 120);
    this.pollTimer = setInterval(() => void this.refreshDevices(), 9000);
    this.installedTimer = setInterval(() => void this.pollInstalled(), 6000);
    if (this.settings.autoPreview) void this.startPreview();
    if (this.settings.libraryRetentionDays > 0) void this.pruneScreenshotLibrary();
  }

  dispose(options: { final?: boolean } = {}): void {
    if (options.final) {
      const rec = this.phoneRecording;
      this.phoneRecording = null;
      if (rec) {
        clearInterval(rec.timer);
        try {
          if (!rec.child.killed) rec.child.kill('SIGINT');
        } catch {
          // ignore
        }
      }
    }
    void this.androidControl?.stop();
    this.androidControl = null;
    void this.bleHid.stop();
    this.artemis.dispose();
    void this.artemisHelper.dispose().catch(() => {});
    for (const timer of [
      this.engineTimer,
      this.pollTimer,
      this.installedTimer,
      this.installWatch,
    ]) {
      if (timer) clearInterval(timer);
    }
    this.engineTimer = null;
    this.pollTimer = null;
    this.installedTimer = null;
    this.installWatch = null;
  }

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  getState(): AppState {
    return {
      devices: this.devices,
      activeDeviceId: this.activeId,
      installed: this.installed,
      catalog: CATALOG,
      models: this.allModels(),
      defaultModels: {
        android: this.settings.defaultAndroidModelId,
        ios: this.settings.defaultIosModelId,
      },
      activity: this.activity,
      preview: {
        active: this.previewActive,
        fps: this.settings.fps,
        paused: false,
        seq: this.previewSeq,
        lastFrameAt: this.lastFrameAt,
        width: this.frameSize?.width ?? null,
        height: this.frameSize?.height ?? null,
      },
      installs: this.installs,
      tools: this.tools,
      settings: this.settings,
      version: this.options.version,
      platform: process.platform,
      qr: this.qr,
    };
  }

  private emitState(): void {
    this.options.broadcast({ type: 'state', state: this.getState() });
  }

  private emitInstall(progress: InstallProgress): void {
    this.installs = { ...this.installs, [progress.appId]: progress };
    this.options.broadcast({ type: 'install', progress });
  }

  private log(level: ActivityLevel, message: string, detail?: string): void {
    const item: ActivityItem = {
      id: `a${Date.now().toString(36)}${(this.activitySeq++).toString(36)}`,
      ts: Date.now(),
      level,
      message,
      detail,
    };
    this.activity = [item, ...this.activity].slice(0, 250);
    this.options.broadcast({ type: 'activity', item });
  }

  private toast(tone: 'success' | 'error' | 'info', title: string, body?: string): void {
    this.options.broadcast({ type: 'toast', tone, title, body });
  }

  private get activeDevice(): DeviceInfo | null {
    return this.devices.find((device) => device.id === this.activeId) ?? null;
  }

  private get activeDemo(): DemoDevice | null {
    if (this.activeId === 'demo-android') return this.demos.android;
    if (this.activeId === 'demo-ios') return this.demos.ios;
    return null;
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  private get settingsPath(): string {
    return join(this.options.dataDir, 'settings.json');
  }

  private async loadSettings(): Promise<void> {
    try {
      const raw = await fs.readFile(this.settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<Settings>;
      const customModels = Array.isArray(parsed.customModels)
        ? parsed.customModels
            .filter((model): model is PhoneModel => isStoredModel(model))
            .slice(0, 40)
            .map((model) => ({
              ...model,
              builtin: false,
              year: Number(model.year) || new Date().getFullYear(),
            }))
        : [];
      this.settings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        fps: clamp(Number(parsed.fps ?? DEFAULT_SETTINGS.fps), 1, 10),
        quality: clamp(Number(parsed.quality ?? DEFAULT_SETTINGS.quality), 40, 95),
        demoPlatform: parsed.demoPlatform === 'ios' ? 'ios' : 'android',
        invertScroll: Boolean(parsed.invertScroll),
        libraryRetentionDays: sanitizeRetentionDays(parsed.libraryRetentionDays),
        customModels,
        defaultAndroidModelId:
          typeof parsed.defaultAndroidModelId === 'string'
            ? parsed.defaultAndroidModelId
            : DEFAULT_ANDROID_MODEL_ID,
        defaultIosModelId:
          typeof parsed.defaultIosModelId === 'string'
            ? parsed.defaultIosModelId
            : DEFAULT_IOS_MODEL_ID,
        androidInputMode: parsed.androidInputMode === 'inject' ? 'inject' : 'uhid',
        safetyMode:
          parsed.safetyMode === 'ask' || parsed.safetyMode === 'always' || parsed.safetyMode === 'auto'
            ? parsed.safetyMode
            : 'auto',
        visionProvider:
          parsed.visionProvider === 'openai-compatible' ||
          parsed.visionProvider === 'manina-locate' ||
          parsed.visionProvider === 'ollama'
            ? parsed.visionProvider
            : 'ollama',
        visionApiUrl: typeof parsed.visionApiUrl === 'string' ? parsed.visionApiUrl : '',
        esp32Devices: Array.isArray(parsed.esp32Devices)
          ? parsed.esp32Devices.filter(
              (entry): entry is Esp32DeviceConfig =>
                Boolean(entry && typeof entry.id === 'string' && typeof entry.host === 'string'),
            )
          : [],
        airplayReceiverPath:
          typeof parsed.airplayReceiverPath === 'string' ? parsed.airplayReceiverPath : '',
      };
      const available = [...BUILTIN_PHONE_MODELS, ...customModels];
      if (
        !available.some(
          (model) =>
            model.id === this.settings.defaultAndroidModelId &&
            model.platform === 'android',
        )
      ) {
        this.settings.defaultAndroidModelId = DEFAULT_ANDROID_MODEL_ID;
      }
      if (
        !available.some(
          (model) =>
            model.id === this.settings.defaultIosModelId && model.platform === 'ios',
        )
      ) {
        this.settings.defaultIosModelId = DEFAULT_IOS_MODEL_ID;
      }
    } catch {
      this.settings = { ...DEFAULT_SETTINGS };
    }
  }

  private async saveSettings(): Promise<void> {
    try {
      await fs.mkdir(this.options.dataDir, { recursive: true });
      await fs.writeFile(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch (error) {
      this.log('warn', 'Could not save settings', error instanceof Error ? error.message : String(error));
    }
  }

  // -------------------------------------------------------------------------
  // Demo hardware profiles
  // -------------------------------------------------------------------------

  private allModels(): PhoneModel[] {
    return [
      ...BUILTIN_PHONE_MODELS,
      ...this.settings.customModels.filter((model) => !model.builtin),
    ];
  }

  private modelById(modelId: string, platform: PhonePlatform): PhoneModel | null {
    return (
      this.allModels().find((model) => model.id === modelId && model.platform === platform) ??
      null
    );
  }

  private defaultModelFor(platform: PhonePlatform): PhoneModel {
    const modelId =
      platform === 'ios'
        ? this.settings.defaultIosModelId
        : this.settings.defaultAndroidModelId;
    return this.modelById(modelId, platform) ?? defaultPhoneModel(platform);
  }

  private applyDefaultModels(): void {
    this.demos.android.setModel(this.defaultModelFor('android'));
    this.demos.ios.setModel(this.defaultModelFor('ios'));
  }

  private syncDemoInfo(platform: PhonePlatform): void {
    const info = this.demos[platform].info();
    const index = this.devices.findIndex((device) => device.id === info.id);
    if (index >= 0) this.devices[index] = info;
    else if (this.devices.length > 0) this.devices.push(info);
    this.lastDeviceSignature = '';
  }

  async selectDemoModel(platform: PhonePlatform, modelId: string): Promise<AppState> {
    const model = this.modelById(modelId, platform);
    if (!model) throw new Error('That phone model is not available for this platform.');
    this.demos[platform].setModel(model);
    this.installs = {};
    this.syncDemoInfo(platform);
    this.log(
      'device',
      `Demo ${platform === 'ios' ? 'iPhone' : 'Android'} is now ${model.name}`,
      `${model.manufacturer} · ${model.osVersion} · ${model.screen.width}×${model.screen.height}`,
    );
    const demoId = `demo-${platform}`;
    if (this.activeId !== demoId) {
      await this.selectDevice(demoId);
    } else {
      this.lastDemoHash = '';
      if (this.previewActive) this.sendDemoFrame(true);
      this.emitState();
    }
    return this.getState();
  }

  async setDefaultModel(platform: PhonePlatform, modelId: string): Promise<AppState> {
    const model = this.modelById(modelId, platform);
    if (!model) throw new Error('That phone model is not available for this platform.');
    const key = platform === 'ios' ? 'defaultIosModelId' : 'defaultAndroidModelId';
    this.settings = { ...this.settings, [key]: modelId };
    await this.saveSettings();
    this.log(
      'success',
      `Default ${platform === 'ios' ? 'iPhone' : 'Android'} demo: ${model.name}`,
      'Used whenever the demo lab starts on this platform.',
    );
    this.toast(
      'success',
      `Default ${platform === 'ios' ? 'iPhone' : 'Android'} updated`,
      model.name,
    );
    this.emitState();
    return this.getState();
  }

  async addPhoneModel(input: NewPhoneModel): Promise<AppState> {
    if (this.settings.customModels.length >= 40) {
      throw new Error('You can save up to 40 custom phone models.');
    }
    const normalized = normalizeNewModel(input);
    const model = makeCustomModel(normalized, this.allModels());
    this.settings = {
      ...this.settings,
      customModels: [...this.settings.customModels, model],
      ...(model.platform === 'ios'
        ? { defaultIosModelId: model.id }
        : { defaultAndroidModelId: model.id }),
    };
    this.demos[model.platform].setModel(model);
    this.syncDemoInfo(model.platform);
    await this.saveSettings();
    if (this.activeId === `demo-${model.platform}`) {
      this.installs = {};
      this.lastDemoHash = '';
      if (this.previewActive) this.sendDemoFrame(true);
    }
    this.log('device', `Custom model added: ${model.name}`, `${model.manufacturer} · ${model.osVersion}`);
    this.toast(
      'success',
      `${model.name} added`,
      `Saved as the default ${model.platform === 'ios' ? 'iPhone' : 'Android'} demo.`,
    );
    this.emitState();
    return this.getState();
  }

  async deletePhoneModel(modelId: string): Promise<AppState> {
    const model = this.settings.customModels.find((candidate) => candidate.id === modelId);
    if (!model) throw new Error('Only custom phone models can be deleted.');
    const platform = model.platform;
    this.settings = {
      ...this.settings,
      customModels: this.settings.customModels.filter((candidate) => candidate.id !== modelId),
      ...(platform === 'ios'
        ? {
            defaultIosModelId:
              this.settings.defaultIosModelId === modelId
                ? DEFAULT_IOS_MODEL_ID
                : this.settings.defaultIosModelId,
          }
        : {
            defaultAndroidModelId:
              this.settings.defaultAndroidModelId === modelId
                ? DEFAULT_ANDROID_MODEL_ID
                : this.settings.defaultAndroidModelId,
          }),
    };
    if (this.demos[platform].info().modelId === modelId) {
      this.demos[platform].setModel(this.defaultModelFor(platform));
      this.installs = {};
      this.syncDemoInfo(platform);
      this.lastDemoHash = '';
      if (this.activeId === `demo-${platform}` && this.previewActive) this.sendDemoFrame(true);
    }
    await this.saveSettings();
    this.log('warn', `Custom model removed: ${model.name}`);
    this.toast('info', `${model.name} removed`);
    this.emitState();
    return this.getState();
  }

  async updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): Promise<AppState> {
    if (key === 'fps') value = clamp(Number(value), 1, 10) as Settings[K];
    if (key === 'quality') value = clamp(Number(value), 40, 95) as Settings[K];
    if (key === 'libraryRetentionDays') value = sanitizeRetentionDays(value) as Settings[K];
    this.settings = { ...this.settings, [key]: value };
    if (key === 'adbPath') {
      this.adb.refreshPath();
      this.detectTools();
      await this.refreshDevices();
    }
    await this.saveSettings();
    if (key === 'demoPlatform' && this.activeDemo) {
      await this.selectDevice(`demo-${value as PhonePlatform}`);
    }
    if (key === 'libraryRetentionDays' && this.settings.libraryRetentionDays > 0) {
      await this.pruneScreenshotLibrary();
    }
    this.emitState();
    return this.getState();
  }

  // -------------------------------------------------------------------------
  // Device discovery
  // -------------------------------------------------------------------------

  private detectTools(): void {
    const adb = this.adb.path;
    this.ios.probe();
    const iosFound = this.ios.canList;
    const iosBridge = this.ios.hasIdb
      ? 'idb'
      : this.ios.hasDevicectl
        ? 'devicectl'
        : this.ios.hasLibimobiledevice
          ? 'libimobiledevice'
          : null;
    const tools: ToolStatus[] = [
      {
        id: 'adb',
        label: 'Android platform-tools',
        found: Boolean(adb),
        path: adb,
        hint: adb
          ? null
          : 'Install with “brew install android-platform-tools”, or set the adb path in Settings.',
        url: 'https://developer.android.com/tools/releases/platform-tools',
      },
      {
        id: 'ios',
        label: 'iOS device bridge',
        found: iosFound,
        path: iosBridge,
        hint: iosFound
          ? null
          : 'Install “brew install libimobiledevice” (plus idb for touch and store links), or Xcode 15+ for devicectl.',
        url: 'https://libimobiledevice.org',
      },
    ];
    this.tools = tools;
  }

  async refreshDevices(options: { initial?: boolean } = {}): Promise<AppState> {
    const hadOnlinePhone = this.devices.some(
      (device) => !device.isDemo && device.status === 'online',
    );
    const previousActive = this.activeId;
    const real: DeviceInfo[] = [];

    if (!this.options.demoOnly && this.adb.path && process.env.PHONEEXPLORER_DISABLE_ADB !== '1') {
      try {
        await this.adb.startServer();
        const raw = await this.adb.listDevices();
        for (const entry of raw) {
          const id = `android:${entry.serial}`;
          if (entry.state === 'unauthorized') {
            real.push(this.androidPlaceholder(entry.serial, 'unauthorized'));
            continue;
          }
          if (entry.state !== 'device') {
            real.push(this.androidPlaceholder(entry.serial, 'offline'));
            continue;
          }
          try {
            const details = await this.adb.details(entry.serial);
            real.push({
              id,
              name: cleanModel(details.model),
              model: cleanModel(details.model),
              platform: 'android',
              osVersion: details.osVersion,
              connection: entry.serial.includes(':') ? 'wifi' : 'usb',
              status: 'online',
              serial: entry.serial,
              resolution: details.resolution,
              battery: details.battery,
              isDemo: false,
              controlEngine: 'adb',
              capabilities: {
                mirror: true,
                input: true,
                store: true,
                launch: true,
                installFile: true,
                installedApps: true,
              },
              hint: null,
            });
          } catch (error) {
            real.push({
              ...this.androidPlaceholder(entry.serial, 'error'),
              hint: error instanceof Error ? error.message : 'Could not read device details.',
            });
          }
        }
      } catch (error) {
        this.log('warn', 'Android discovery failed', messageOf(error));
      }
    }

    if (!this.options.demoOnly && this.ios.canList && process.env.PHONEEXPLORER_DISABLE_IOS !== '1') {
      try {
        const list = await this.ios.listDevices();
        for (const device of list) {
          const resolution = this.iosPointSizes.get(device.udid) ?? device.resolution;
          const bleReady = this.bleReadyFor(`ios:${device.udid}`);
          const canInput = this.ios.canTap || bleReady;
          real.push({
            id: `ios:${device.udid}`,
            name: device.name,
            model: device.model,
            platform: 'ios',
            osVersion: device.osVersion.replace(/^iOS\s+/i, ''),
            connection: device.connection,
            status: device.state === 'unauthorized' ? 'unauthorized' : 'online',
            serial: device.udid,
            resolution,
            battery: device.battery,
            isDemo: false,
            controlEngine: this.ios.canTap ? 'idb' : bleReady ? 'ble-hid' : undefined,
            capabilities: {
              mirror: this.ios.canScreenshot || Boolean(this.mirrorController?.airplayStatus().available),
              liveVideo: Boolean(this.mirrorController?.airplayStatus().available),
              input: canInput,
              store: this.ios.canOpenUrl,
              launch: this.ios.canLaunch,
              installFile: this.ios.canInstall,
              installedApps: this.ios.hasIdb || this.ios.canInstall,
            },
            hint:
              device.state === 'unauthorized'
                ? 'Unlock the iPhone and tap Trust.'
                : canInput
                  ? null
                  : 'Install idb or enable macOS BLE HID to control this iPhone.',
          });
        }
      } catch (error) {
        this.log('warn', 'iOS discovery failed', messageOf(error));
      }
    }

    if (!this.options.demoOnly && this.settings.esp32Devices.length > 0) {
      const espChecks = await Promise.all(
        this.settings.esp32Devices.map(async (cfg) => {
          const client = this.esp32ClientForConfig(cfg);
          const reachable = await client.ping(1200);
          return { cfg, reachable };
        }),
      );
      for (const { cfg, reachable } of espChecks) {
        real.push({
          id: `ios:esp32:${cfg.id}`,
          name: cfg.name,
          model: 'iPhone (ESP32-S3)',
          platform: 'ios',
          osVersion: 'AirPlay + HID',
          connection: 'wifi',
          status: reachable ? 'online' : 'offline',
          serial: cfg.host,
          resolution: cfg.resolution ?? { width: 480, height: 1040 },
          battery: null,
          isDemo: false,
          controlEngine: 'esp32',
          capabilities: {
            liveVideo: true,
            mirror: true,
            input: true,
            store: false,
            launch: false,
            installFile: false,
            installedApps: false,
          },
          hint: reachable
            ? null
            : `ESP32-S3 unreachable at ${cfg.host}:${cfg.controlPort}. Check power and Wi-Fi.`,
        });
      }
    }

    const demoDevices = [this.demos.android.info(), this.demos.ios.info()];
    this.devices = [...real, ...demoDevices];

    const activeStillThere = this.devices.some(
      (device) => device.id === this.activeId && device.status === 'online',
    );

    if (!activeStillThere) {
      const wasDemo = previousActive?.startsWith('demo-');
      const next =
        (wasDemo ? real.find((device) => device.status === 'online') : null) ??
        real.find((device) => device.status === 'online') ??
        this.devices.find((device) => device.isDemo) ??
        null;
      if (next) {
        this.activeId = next.id;
        this.pendingScroll = null;
        this.installed = [];
        void this.refreshInstalled();
        if (this.previewActive) void this.startPreview(true);
      } else {
        this.activeId = null;
        this.pendingScroll = null;
      }
    }

    this.syncControlSession();

    if (!hadOnlinePhone && this.activeId === previousActive && previousActive?.startsWith('demo-')) {
      const first = real.find((device) => device.status === 'online');
      if (first) {
        this.log('device', `${first.name} connected`, `${first.osVersion} · ${first.connection.toUpperCase()}`);
        this.toast('success', `${first.name} connected`, 'Switched to the physical device.');
        await this.selectDevice(first.id);
      }
    }

    const signature = JSON.stringify(
      this.devices.map((device) => [device.id, device.status, device.battery, device.name, device.controlEngine, device.capabilities]),
    );
    if (signature !== this.lastDeviceSignature || options.initial) {
      this.lastDeviceSignature = signature;
      this.detectTools();
      this.emitState();
    }
    return this.getState();
  }

  private androidPlaceholder(serial: string, status: 'unauthorized' | 'offline' | 'error'): DeviceInfo {
    return {
      id: `android:${serial}`,
      name: status === 'unauthorized' ? 'Unauthorized Android' : 'Android device',
      model: 'Android',
      platform: 'android',
      osVersion: 'Android',
      connection: serial.includes(':') ? 'wifi' : 'usb',
      status,
      serial,
      resolution: null,
      battery: null,
      isDemo: false,
      capabilities: {
        mirror: false,
        input: false,
        store: false,
        launch: false,
        installFile: false,
        installedApps: false,
      },
      hint:
        status === 'unauthorized'
          ? 'Unlock the phone and tap “Allow” on the USB debugging prompt.'
          : status === 'offline'
            ? 'The device is offline. Reconnect the cable or run “adb reconnect”.'
            : 'The device could not be read. Check USB debugging.',
    };
  }

  async selectDevice(deviceId: string): Promise<AppState> {
    const device = this.devices.find((candidate) => candidate.id === deviceId);
    if (!device) return this.getState();
    if (device.status !== 'online') {
      this.toast('error', `${device.name} is ${device.status}`, device.hint ?? undefined);
      return this.getState();
    }
    if (this.previewActive) await this.stopPreview();
    await this.stopControlSession();
    this.pendingScroll = null;
    this.activeId = device.id;
    this.installed = [];
    this.installedSignature = '';
    this.qr = null;
    this.installs = {};
    this.pendingInstall = null;
    if (this.installWatch) clearInterval(this.installWatch);
    this.installWatch = null;
    if (device.isDemo) {
      this.settings = { ...this.settings, demoPlatform: device.platform };
      void this.saveSettings();
      this.log('device', `Demo ${device.name} selected`, 'Simulated locally — no phone required.');
    } else {
      this.log('device', `${device.name} selected`, `${device.osVersion} · ${device.connection.toUpperCase()}`);
    }
    await this.refreshInstalled();
    this.emitState();
    if (this.settings.autoPreview && device.capabilities.mirror) {
      await this.startPreview();
    }
    this.syncControlSession();
    return this.getState();
  }

  async useDemo(platform: PhonePlatform | null): Promise<AppState> {
    if (platform) return this.selectDevice(`demo-${platform}`);
    const real = this.devices.find((device) => !device.isDemo && device.status === 'online');
    if (real) return this.selectDevice(real.id);
    this.toast('info', 'No physical device found', 'Connect a phone over USB or Wi-Fi to switch.');
    return this.getState();
  }

  // -------------------------------------------------------------------------
  // Installed apps
  // -------------------------------------------------------------------------

  private async refreshInstalled(): Promise<void> {
    if (this.installedBusy) return;
    const device = this.activeDevice;
    if (!device) return;
    this.installedBusy = true;
    try {
      if (device.isDemo) {
        const demo = this.activeDemo;
        if (!demo) return;
        this.installed = demo.installedIds().map((id) => this.catalogInstalled(id, false));
      } else if (device.platform === 'android') {
        const { all, thirdParty } = await this.adb.installedPackages(device.serial);
        const known: InstalledApp[] = [];
        const knownPackages = new Set<string>();
        for (const app of CATALOG) {
          if (all.has(app.androidPackage)) {
            known.push(this.catalogInstalled(app.id, !thirdParty.has(app.androidPackage)));
            knownPackages.add(app.androidPackage);
          }
        }
        const unknown = [...thirdParty]
          .filter((pkg) => !knownPackages.has(pkg))
          .sort()
          .slice(0, 80)
          .map<InstalledApp>((pkg) => ({
            appId: null,
            name: prettyPackageName(pkg),
            packageId: pkg,
            version: null,
            system: false,
          }));
        this.installed = [...known, ...unknown];
      } else {
        const apps = await this.ios.installedApps(device.serial);
        const known: InstalledApp[] = [];
        const seen = new Set<string>();
        for (const app of apps) {
          const catalog = findAppByPackage(app.bundleId);
          if (catalog) {
            known.push({
              appId: catalog.id,
              name: catalog.name,
              packageId: app.bundleId,
              version: app.version,
              system: app.system,
            });
            seen.add(app.bundleId);
          }
        }
        const unknown = apps
          .filter((app) => !seen.has(app.bundleId) && !app.system)
          .slice(0, 80)
          .map<InstalledApp>((app) => ({
            appId: null,
            name: app.name,
            packageId: app.bundleId,
            version: app.version,
            system: app.system,
          }));
        this.installed = [...known, ...unknown];
      }
      const signature = JSON.stringify(
        this.installed.map((item) => [item.appId, item.packageId, item.system]),
      );
      if (signature !== this.installedSignature) {
        this.installedSignature = signature;
        this.emitState();
      }
      this.checkPendingInstall();
    } catch (error) {
      this.log('warn', 'Could not read installed apps', messageOf(error));
    } finally {
      this.installedBusy = false;
    }
  }

  private catalogInstalled(appId: string, system: boolean): InstalledApp {
    const app = CATALOG_BY_ID[appId];
    const device = this.activeDevice;
    return {
      appId,
      name: app.name,
      packageId: device?.platform === 'ios' ? app.iosBundleId : app.androidPackage,
      version: null,
      system,
    };
  }

  private async pollInstalled(): Promise<void> {
    const device = this.activeDevice;
    if (!device || device.status !== 'online') return;
    await this.refreshInstalled();
  }

  // -------------------------------------------------------------------------
  // Preview
  // -------------------------------------------------------------------------

  async startPreview(restart = false): Promise<AppState> {
    const device = this.activeDevice;
    if (!device) {
      this.toast('error', 'No device selected');
      return this.getState();
    }
    if (!device.capabilities.mirror) {
      this.toast('error', 'Mirroring is unavailable', device.hint ?? undefined);
      return this.getState();
    }
    if (this.previewActive && !restart) return this.getState();
    this.previewActive = true;
    this.realErrors = 0;
    this.lastFrameAt = null;
    this.lastDemoHash = '';
    this.frameSize = null;
    this.emitState();
    if (device.isDemo) {
      this.sendDemoFrame(true);
    } else {
      void this.captureReal(device);
    }
    return this.getState();
  }

  async stopPreview(): Promise<AppState> {
    this.previewActive = false;
    this.frameSize = null;
    this.emitState();
    return this.getState();
  }

  private async engineTick(): Promise<void> {
    const now = Date.now();
    const demo = this.activeDemo;
    if (demo) {
      const tick = demo.tick(now);
      if (tick.install && !tick.completedAppId) {
        const last = this.lastInstallEmit.get(tick.install.appId) ?? 0;
        if (tick.install.progress - last > 0.008) {
          this.lastInstallEmit.set(tick.install.appId, tick.install.progress);
          this.emitInstall({
            appId: tick.install.appId,
            phase: tick.install.phase,
            progress: tick.install.progress,
            message:
              tick.install.phase === 'downloading'
                ? 'Downloading from the store'
                : 'Installing on the demo phone',
          });
        }
      }
      if (tick.completedAppId) {
        const app = CATALOG_BY_ID[tick.completedAppId];
        this.lastInstallEmit.delete(tick.completedAppId);
        this.emitInstall({
          appId: tick.completedAppId,
          phase: 'done',
          progress: 1,
          message: 'Installed on the demo phone',
        });
        this.log('success', `${app.name} installed`, 'Demo device · package added to the launcher');
        this.toast('success', `${app.name} installed`, 'Tap Open to launch it on the demo phone.');
        await this.refreshInstalled();
      }
      if (this.previewActive) {
        const minute = new Date(now).toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: false,
        });
        const heartbeat = now - (this.lastFrameAt ?? 0) > 1000;
        const installing = Boolean(demo.installState());
        const progressTick = installing && now - (this.lastFrameAt ?? 0) > 150;
        if (heartbeat || minute !== this.lastMinute || (tick.changed && progressTick)) {
          this.lastMinute = minute;
          // Force a resend even when nothing changed: a renderer that attached
          // after the previous frame must still receive a first paint.
          this.sendDemoFrame(true);
        } else if (tick.changed) {
          this.sendDemoFrame(false);
        }
      }
      return;
    }

    if (!this.previewActive) return;
    const device = this.activeDevice;
    if (!device || device.status !== 'online') return;
    const interval = 1000 / Math.max(1, this.settings.fps);
    if (!this.realBusy && now - (this.lastFrameAt ?? 0) >= interval) {
      await this.captureReal(device);
    }
  }

  private sendDemoFrame(force: boolean): void {
    const demo = this.activeDemo;
    if (!demo) return;
    const rendered = demo.render();
    const hash = `${rendered.svg.length}:${rendered.hotspots.length}:${rendered.svg.slice(-160)}`;
    if (!force && hash === this.lastDemoHash) return;
    this.lastDemoHash = hash;
    this.previewSeq += 1;
    this.lastFrameAt = Date.now();
    this.frameSize = { width: rendered.width, height: rendered.height };
    const frame: FramePayload = {
      deviceId: demo.id,
      mime: 'image/svg+xml',
      data: `data:image/svg+xml;base64,${Buffer.from(rendered.svg, 'utf8').toString('base64')}`,
      width: rendered.width,
      height: rendered.height,
      seq: this.previewSeq,
      hotspots: rendered.hotspots,
    };
    this.options.broadcast({ type: 'frame', frame });
  }

  private async captureReal(device: DeviceInfo): Promise<void> {
    if (this.realBusy) return;
    this.realBusy = true;
    try {
      let buffer: Buffer;
      if (this.mirrorController?.isActiveFor(device.id)) {
        const grabbed = await this.mirrorController.grabFrame().catch(() => null);
        if (!grabbed) return;
        buffer = grabbed.png;
      } else if (device.platform === 'android') {
        buffer = await this.adb.screenshot(device.serial);
      } else if (device.id.startsWith('ios:esp32:')) {
        // ESP32 iPhones stream live H.264 via LiveMirror instead of screenshot polling.
        this.previewActive = false;
        this.emitState();
        return;
      } else {
        buffer = await this.ios.screenshot(device.serial);
      }
      const image = nativeImage.createFromBuffer(buffer, { scaleFactor: 1 });
      if (image.isEmpty()) throw new Error('The screenshot could not be decoded.');
      const size = image.getSize();
      if (device.platform === 'ios' && !this.iosPointSizes.has(device.serial)) {
        const scale = size.width % 3 === 0 ? 3 : 2;
        const points = {
          width: Math.round(size.width / scale),
          height: Math.round(size.height / scale),
        };
        this.iosPointSizes.set(device.serial, points);
        device.resolution = points;
        this.emitState();
      }
      let output = image;
      if (size.width > 760) {
        output = image.resize({ width: 720, quality: 'good' });
      }
      const jpeg = output.toJPEG(this.settings.quality);
      this.previewSeq += 1;
      this.lastFrameAt = Date.now();
      this.realErrors = 0;
      this.frameSize = size;
      const frame: FramePayload = {
        deviceId: device.id,
        mime: 'image/jpeg',
        data: jpeg.toString('base64'),
        width: size.width,
        height: size.height,
        seq: this.previewSeq,
      };
      this.options.broadcast({ type: 'frame', frame });
    } catch (error) {
      this.realErrors += 1;
      this.lastFrameAt = Date.now();
      if (this.realErrors === 1) {
        this.log('warn', 'Mirror frame failed', messageOf(error));
      }
      if (this.realErrors >= 4) {
        this.previewActive = false;
        this.options.broadcast({
          type: 'preview',
          active: false,
          reason: messageOf(error),
        });
        this.log('error', 'Preview stopped', messageOf(error));
        this.emitState();
      }
    } finally {
      this.realBusy = false;
    }
  }

  // -------------------------------------------------------------------------
  // Native control session
  // -------------------------------------------------------------------------

  scrcpyServerPath(): string {
    return app.isPackaged
      ? join(process.resourcesPath, 'scrcpy-server')
      : join(app.getAppPath(), 'vendor', 'scrcpy-server');
  }

  private demoGestureNotice(kind: string, title: string, body: string): void {
    const now = Date.now();
    if (now - (this.demoGestureNotices.get(kind) ?? 0) < 2500) return;
    this.demoGestureNotices.set(kind, now);
    this.toast('info', title, body);
  }

  private setControlEngine(deviceId: string, engine: ControlEngine): void {
    const device = this.devices.find((candidate) => candidate.id === deviceId);
    if (device && device.controlEngine !== engine) {
      device.controlEngine = engine;
      this.emitState();
    }
  }

  private async stopControlSession(): Promise<void> {
    this.controlAttemptSerial = null;
    const session = this.androidControl;
    this.androidControl = null;
    if (session) {
      const device = this.devices.find(
        (candidate) => !candidate.isDemo && candidate.serial === session.deviceSerial,
      );
      if (device) this.setControlEngine(device.id, 'adb');
      await session.stop().catch(() => undefined);
    }
  }

  private syncControlSession(): void {
    const device = this.activeDevice;
    if (!device || device.isDemo || device.platform !== 'android' || device.status !== 'online') {
      void this.stopControlSession();
      return;
    }
    if (this.controlAttemptSerial === device.serial && this.androidControl) {
      if (this.androidControl.ready) this.setControlEngine(device.id, 'scrcpy');
      return;
    }
    // A failed session is not retried every poll; re-selecting the device is
    // the explicit retry.
    this.controlAttemptSerial = device.serial;
    const session = this.androidControl ?? new ScrcpyControl({
      serverPath: this.scrcpyServerPath(),
      onLog: (message) => {
        if (/error|fail|exception|denied/i.test(message)) {
          this.log('warn', 'scrcpy control', message);
        }
      },
      onExit: () => {
        if (this.activeId === device.id) this.setControlEngine(device.id, 'adb');
      },
    });
    this.androidControl = session;
    const width = device.resolution?.width ?? 1080;
    const height = device.resolution?.height ?? 2400;
    void session
      .start(device.serial, width, height)
      .then(() => {
        if (this.activeId !== device.id || this.androidControl !== session) {
          void session.stop();
          return;
        }
        this.setControlEngine(device.id, 'scrcpy');
        this.log(
          'success',
          'Multi-touch control ready',
          'scrcpy 3.3.3 · two-finger pinch enabled; single touch stays on adb',
        );
      })
      .catch((error) => {
        if (this.androidControl !== session || this.activeId !== device.id) return;
        this.setControlEngine(device.id, 'adb');
        this.log(
          'warn',
          'Multi-touch control unavailable',
          `${messageOf(error)} · basic adb touch remains active`,
        );
      });
  }

  // -------------------------------------------------------------------------
  // Screenshot library
  // -------------------------------------------------------------------------

  private async ensureScreenshotDir(): Promise<string> {
    if (this.screenshotRoot) return this.screenshotRoot;
    const preferred =
      process.env.PHONEEXPLORER_SCREENSHOT_DIR ||
      join(app.getPath('pictures'), 'PhoneExplorer');
    try {
      await fs.mkdir(preferred, { recursive: true });
      this.screenshotRoot = preferred;
      return preferred;
    } catch {
      // Sandboxes and unusual home directories may not allow Pictures.
      // Keep the library working inside the app's data directory instead.
      const fallback = join(this.options.dataDir, 'screenshots');
      await fs.mkdir(fallback, { recursive: true });
      this.screenshotRoot = fallback;
      return fallback;
    }
  }

  async getScreenshotsFolder(): Promise<string> {
    return this.ensureScreenshotDir();
  }

  async getArtefactsFolder(): Promise<string> {
    return this.ensureArtefactDir();
  }

  private async readScreenshotIndex(dir: string): Promise<ScreenshotIndex> {
    try {
      const raw = await fs.readFile(join(dir, 'index.json'), 'utf8');
      const parsed = JSON.parse(raw) as Partial<ScreenshotIndex>;
      const items = Array.isArray(parsed.items)
        ? parsed.items.filter(
            (item): item is StoredScreenshot =>
              Boolean(item) &&
              typeof item.id === 'string' &&
              typeof item.createdAt === 'number' &&
              typeof item.width === 'number' &&
              typeof item.height === 'number' &&
              typeof item.deviceName === 'string' &&
              (item.platform === 'android' || item.platform === 'ios' || item.platform === null),
          )
        : [];
      return { version: 1, items };
    } catch {
      return { version: 1, items: [] };
    }
  }

  private async writeScreenshotIndex(dir: string, items: StoredScreenshot[]): Promise<void> {
    const target = join(dir, 'index.json');
    const temporary = `${target}.tmp`;
    await fs.writeFile(
      temporary,
      JSON.stringify({ version: 1, items } satisfies ScreenshotIndex, null, 2),
      'utf8',
    );
    try {
      await fs.rename(temporary, target);
    } catch {
      await fs.rm(target, { force: true });
      await fs.rename(temporary, target);
    }
  }

  private withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.indexQueue.then(fn, fn);
    this.indexQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private forgetThumbnail(path: string): void {
    for (const key of this.thumbnailCache.keys()) {
      if (key.startsWith(`${path}:`)) this.thumbnailCache.delete(key);
    }
  }

  private screenshotFromPath(
    path: string,
    meta: StoredScreenshot,
    cacheKey?: string,
  ): Screenshot | null {
    const cached = cacheKey ? this.thumbnailCache.get(cacheKey) : undefined;
    if (cached) {
      return {
        id: meta.id,
        name: basename(path),
        path,
        createdAt: meta.createdAt,
        width: cached.width || meta.width,
        height: cached.height || meta.height,
        deviceName: meta.deviceName,
        platform: meta.platform,
        thumbnail: cached.thumbnail,
        caption: meta.caption,
        group: meta.group,
      };
    }
    const image = nativeImage.createFromPath(path);
    if (image.isEmpty()) return null;
    const size = image.getSize();
    const thumbnail = image.resize({ width: 180, quality: 'good' }).toDataURL();
    if (cacheKey) {
      if (this.thumbnailCache.size >= 400) {
        const oldestKey = this.thumbnailCache.keys().next().value;
        if (oldestKey) this.thumbnailCache.delete(oldestKey);
      }
      this.thumbnailCache.set(cacheKey, { width: size.width, height: size.height, thumbnail });
    }
    return {
      id: meta.id,
      name: basename(path),
      path,
      createdAt: meta.createdAt,
      width: size.width || meta.width,
      height: size.height || meta.height,
      deviceName: meta.deviceName,
      platform: meta.platform,
      thumbnail,
      caption: meta.caption,
      group: meta.group,
    };
  }

  async listScreenshots(
    options: { offset?: number; limit?: number; ids?: string[] } = {},
  ): Promise<Screenshot[]> {
    const root = await this.ensureScreenshotDir();
    const index = await this.readScreenshotIndex(root);
    const byId = new Map(index.items.map((item) => [item.id, item]));
    const files: Array<{ id: string; path: string; stat: import('node:fs').Stats }> = [];
    const rootEntries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of rootEntries) {
      if (entry.isFile() && /\.png$/i.test(entry.name)) {
        if (!/^[A-Za-z0-9._-]+\.png$/i.test(entry.name)) continue;
        const path = join(root, entry.name);
        const stat = await fs.stat(path).catch(() => null);
        if (stat?.isFile()) files.push({ id: entry.name, path, stat });
        continue;
      }
      if (entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)) {
        const dated = await fs.readdir(join(root, entry.name)).catch(() => []);
        for (const name of dated) {
          if (!/\.png$/i.test(name) || !/^[A-Za-z0-9._-]+\.png$/i.test(name)) continue;
          const id = `${entry.name}/${name}`;
          const path = join(root, id);
          const stat = await fs.stat(path).catch(() => null);
          if (stat?.isFile()) files.push({ id, path, stat });
        }
      }
    }
    const shots: Screenshot[] = [];
    // Choose recent captures before decoding thumbnails; directory order puts old dates first.
    files.sort((a, b) =>
      (byId.get(b.id)?.createdAt ?? b.stat.mtimeMs) -
      (byId.get(a.id)?.createdAt ?? a.stat.mtimeMs),
    );
    let page: typeof files;
    if (options.ids) {
      const wanted = new Set(options.ids);
      page = files.filter((file) => wanted.has(file.id)).slice(0, 200);
    } else {
      const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
      const limit = clamp(Math.floor(Number(options.limit) || 120), 1, 400);
      page = files.slice(offset, offset + limit);
    }
    for (const file of page) {
      const meta = byId.get(file.id) ?? {
        id: file.id,
        createdAt: file.stat.mtimeMs,
        width: 0,
        height: 0,
        deviceName: 'Phone screen',
        platform: null,
      };
      const cacheKey = `${file.path}:${file.stat.mtimeMs}:${file.stat.size}`;
      const shot = this.screenshotFromPath(file.path, meta, cacheKey);
      if (shot) shots.push(shot);
    }
    shots.sort((a, b) => b.createdAt - a.createdAt);
    return shots;
  }

  /**
   * Deletes screenshots, recording frames and recordings older than the
   * libraryRetentionDays setting (0 keeps everything). The index is rebuilt
   * so it never references removed files.
   */
  async pruneScreenshotLibrary(now = Date.now()): Promise<number> {
    const days = this.settings.libraryRetentionDays;
    if (!days || days <= 0) return 0;
    const root = await this.ensureScreenshotDir();
    const cutoff = now - days * 24 * 60 * 60 * 1000;
    let removed = 0;
    const removeIfOld = async (path: string): Promise<void> => {
      const stat = await fs.stat(path).catch(() => null);
      if (!stat?.isFile() || stat.mtimeMs >= cutoff) return;
      await fs.unlink(path).catch(() => undefined);
      this.forgetThumbnail(path);
      removed += 1;
    };
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && /\.png$/i.test(entry.name)) {
        await removeIfOld(join(root, entry.name));
        continue;
      }
      if (entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)) {
        const dayDir = join(root, entry.name);
        for (const name of await fs.readdir(dayDir).catch(() => [])) {
          if (/\.png$/i.test(name)) await removeIfOld(join(dayDir, name));
        }
        const left = await fs.readdir(dayDir).catch(() => []);
        if (left.length === 0) await fs.rm(dayDir, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      if (entry.isDirectory() && entry.name === 'Recordings') {
        const recDir = join(root, entry.name);
        const recEntries = await fs.readdir(recDir, { withFileTypes: true }).catch(() => []);
        for (const rec of recEntries) {
          const recPath = join(recDir, rec.name);
          if (rec.isDirectory() && /^frames-/.test(rec.name)) {
            const stat = await fs.stat(recPath).catch(() => null);
            if (stat && stat.mtimeMs < cutoff) {
              await fs.rm(recPath, { recursive: true, force: true }).catch(() => undefined);
              removed += 1;
            }
          } else if (rec.isFile() && /^Recording-.*\.mp4$/i.test(rec.name)) {
            await removeIfOld(recPath);
          }
        }
      }
    }
    await this.withIndexLock(async () => {
      const index = await this.readScreenshotIndex(root);
      const kept: StoredScreenshot[] = [];
      for (const item of index.items) {
        const stat = await fs.stat(join(root, item.id)).catch(() => null);
        if (stat?.isFile()) kept.push(item);
      }
      if (kept.length !== index.items.length) await this.writeScreenshotIndex(root, kept);
    });
    if (removed > 0) {
      this.log('info', 'Library cleaned up', `${removed} item(s) older than ${days} days removed`);
    }
    return removed;
  }

  async chooseWithLaya(
    state: Record<string, unknown>,
    candidates: LayaCandidate[],
  ): Promise<LayaChoice> {
    return this.laya.choose(state, candidates);
  }

  private async ensureRecordingDir(): Promise<string> {
    if (this.recordingRoot) return this.recordingRoot;
    const shots = await this.ensureScreenshotDir();
    const dir = join(shots, 'Recordings');
    await fs.mkdir(dir, { recursive: true });
    this.recordingRoot = dir;
    return dir;
  }

  async startPhoneRecording(): Promise<RecordingStart> {
    if (this.phoneRecording) throw new Error('A phone recording is already running.');
    const device = this.activeDevice;
    if (!device || device.platform !== 'android' || device.isDemo) {
      throw new Error('Connect a real Android phone to record.');
    }
    const bin = this.adb.path;
    if (!bin) throw new Error('adb was not found.');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const dir = await this.ensureRecordingDir();
    const local = join(dir, `Recording-${stamp}.mp4`);
    const remote = `/sdcard/PhoneExplorer-recording-${Date.now()}.mp4`;
    const child = spawn(
      bin,
      [
        '-s',
        device.serial,
        'shell',
        'screenrecord',
        '--bit-rate',
        '8000000',
        '--time-limit',
        '300',
        remote,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const startedAt = Date.now();
    const timer = setInterval(() => {
      void this.captureRecordingShot();
    }, 2000);
    this.phoneRecording = {
      child,
      serial: device.serial,
      remote,
      local,
      startedAt,
      timer,
      shots: [],
      tickBusy: false,
    };
    child.once('error', (error) => {
      this.log('error', 'Phone recording failed', error.message);
    });
    child.once('exit', (code) => {
      if (code && code !== 0 && stderr.trim()) {
        this.log('warn', 'Phone recording ended', stderr.trim().slice(0, 400));
      }
    });
    this.log('info', 'Phone recording started', local);
    return { startedAt, videoPath: local };
  }

  private async captureRecordingShot(): Promise<void> {
    const rec = this.phoneRecording;
    if (!rec || rec.tickBusy) return;
    rec.tickBusy = true;
    try {
      const result = await this.adb.run(
        ['-s', rec.serial, 'exec-out', 'screencap', '-p'],
        12_000,
      );
      if (result.stdout.length < 1_000) return;
      const elapsed = Math.max(0, Math.round((Date.now() - rec.startedAt) / 1000));
      const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const ss = String(elapsed % 60).padStart(2, '0');
      const shot = await this.captureScreenshot({
        dataUrl: `data:image/png;base64,${result.stdout.toString('base64')}`,
        label: `Recording · ${mm}:${ss}`,
        caption: `A phone screenshot captured while the user was moving through the app at ${mm}:${ss}.`,
        group: 'recording',
        quiet: true,
      });
      rec.shots.push(shot);
    } catch (error) {
      this.log(
        'warn',
        'Recording screenshot missed',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      rec.tickBusy = false;
    }
  }

  async stopPhoneRecording(owner?: string): Promise<RecordingResult> {
    const rec = this.phoneRecording;
    if (!rec) throw new BridgeRequestError('No phone recording is running.', 409);
    if (owner && owner !== rec.serial && owner !== `android:${rec.serial}`) {
      throw new BridgeRequestError('The recording belongs to another device.', 409);
    }
    this.phoneRecording = null;
    clearInterval(rec.timer);
    try {
      await this.adb.text(rec.serial, ['shell', 'pkill', '-INT', 'screenrecord'], 8_000);
    } catch {
      // screenrecord may already have hit its time limit.
    }
    await new Promise((resolve) => setTimeout(resolve, 1400));
    try {
      if (!rec.child.killed) rec.child.kill('SIGINT');
    } catch {
      // ignore
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    let videoPath = '';
    try {
      await this.adb.run(['-s', rec.serial, 'pull', rec.remote, rec.local], 30_000);
      const stat = await fs.stat(rec.local);
      if (stat.isFile() && stat.size > 1024) videoPath = rec.local;
      await this.adb.text(rec.serial, ['shell', 'rm', '-f', rec.remote], 8_000).catch(() => '');
    } catch (error) {
      this.log('warn', 'Could not pull the recording', String(error));
    }

    const videoShots: Screenshot[] = [];
    if (videoPath) {
      try {
        videoShots.push(...(await this.extractVideoFrames(videoPath)));
      } catch (error) {
        this.log('warn', 'Could not extract recording frames', String(error));
      }
    }
    const shots = [...rec.shots, ...videoShots].sort((a, b) => a.createdAt - b.createdAt);
    this.log('success', 'Phone recording stopped', `${shots.length} screenshots`);
    this.toast('success', 'Recording finished', `${shots.length} screenshots extracted`);
    return {
      startedAt: rec.startedAt,
      stoppedAt: Date.now(),
      videoPath,
      screenshots: shots,
    };
  }

  private async extractVideoFrames(videoPath: string): Promise<Screenshot[]> {
    const dir = join(await this.ensureRecordingDir(), `frames-${Date.now()}`);
    await fs.mkdir(dir, { recursive: true });
    const output = join(dir, 'frame-%03d.jpg');
    const ffmpegBin = resolveFfmpegBinary();
    const run = (args: string[]): Promise<void> =>
      new Promise((resolve, reject) => {
        execFile(ffmpegBin, args, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }, (error, _stdout, stderr) => {
          if (error) reject(new Error(stderr.trim() || error.message));
          else resolve();
        });
      });
    await run([
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      videoPath,
      '-vf',
      "select='eq(n,0)+gt(scene,0.12)',scale=720:-2",
      '-fps_mode',
      'vfr',
      '-q:v',
      '2',
      output,
    ]);
    let files = (await fs.readdir(dir)).filter((file) => /^frame-\d+\.jpg$/.test(file)).sort();
    if (files.length < 3) {
      // A static UI may produce only the opening scene frame. Sample the
      // recording at one frame per second as a fallback.
      const fallback = join(dir, 'fallback-%03d.jpg');
      await run([
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        videoPath,
        '-vf',
        'fps=1,scale=720:-2',
        '-q:v',
        '2',
        fallback,
      ]);
      const extra = (await fs.readdir(dir))
        .filter((file) => /^fallback-\d+\.jpg$/.test(file))
        .sort();
      files = [...files, ...extra];
    }
    const shots: Screenshot[] = [];
    for (const [index, file] of files.slice(0, 40).entries()) {
      const buffer = await fs.readFile(join(dir, file));
      const shot = await this.captureScreenshot({
        dataUrl: `data:image/jpeg;base64,${buffer.toString('base64')}`,
        label: `Video frame ${String(index + 1).padStart(2, '0')}`,
        caption: 'A distinct keyframe extracted from the phone recording video.',
        group: 'recording',
        quiet: true,
      });
      shots.push(shot);
    }
    await fs.rm(dir, { recursive: true, force: true });
    return shots;
  }

  private activeOnlineAndroid(): DeviceInfo {
    const device = this.activeDevice;
    if (!device || device.platform !== 'android' || device.isDemo) {
      throw new Error('Select a connected Android phone first.');
    }
    if (device.status !== 'online') {
      throw new Error(`The phone is ${device.status}. Reconnect it and try again.`);
    }
    return device;
  }

  private activeOnlinePhone(): DeviceInfo {
    const device = this.activeDevice;
    if (!device || device.isDemo) {
      throw new Error('Select a connected physical phone first.');
    }
    if (device.status !== 'online') {
      throw new Error(`The phone is ${device.status}. Reconnect it and try again.`);
    }
    return device;
  }

  private esp32ClientForConfig(cfg: Esp32DeviceConfig): Esp32HidClient {
    const key = `${cfg.id}:${cfg.host}:${cfg.controlPort}:${cfg.pointerMode}`;
    let client = this.esp32Clients.get(key);
    if (!client) {
      client = new Esp32HidClient(cfg);
      this.esp32Clients.set(key, client);
    }
    return client;
  }

  private esp32ForDevice(device: DeviceInfo): Esp32HidClient | null {
    if (!device.id.startsWith('ios:esp32:')) return null;
    const id = device.id.slice('ios:esp32:'.length);
    const cfg = this.settings.esp32Devices.find((entry) => entry.id === id);
    return cfg ? this.esp32ClientForConfig(cfg) : null;
  }

  async addEsp32Device(
    input: Omit<Esp32DeviceConfig, 'id'> & { id?: string },
  ): Promise<AppState> {
    const host = input.host.trim();
    if (!host) throw new Error('ESP32 host or IP address is required.');
    const id =
      (input.id?.trim() || host.replace(/[^a-zA-Z0-9_-]/g, '-')).slice(0, 48) ||
      `esp32-${Date.now()}`;
    const config: Esp32DeviceConfig = {
      id,
      name: input.name.trim() || `iPhone ESP32 (${host})`,
      host,
      videoPort: Number(input.videoPort) || ESP32_DEFAULT_VIDEO_PORT,
      controlPort: Number(input.controlPort) || ESP32_DEFAULT_CONTROL_PORT,
      pointerMode: input.pointerMode === 'relative' ? 'relative' : 'abs',
      ...(input.resolution ? { resolution: input.resolution } : {}),
    };
    const next = [
      ...this.settings.esp32Devices.filter((entry) => entry.id !== id),
      config,
    ];
    this.settings = { ...this.settings, esp32Devices: next };
    await this.saveSettings();
    await this.refreshDevices();
    this.emitState();
    return this.getState();
  }

  async removeEsp32Device(id: string): Promise<AppState> {
    const next = this.settings.esp32Devices.filter((entry) => entry.id !== id);
    this.settings = { ...this.settings, esp32Devices: next };
    await this.saveSettings();
    await this.refreshDevices();
    this.emitState();
    return this.getState();
  }

  iosLogicalSize(deviceId: string | null): { width: number; height: number } {
    const device = this.devices.find(d => d.id === deviceId && d.platform === 'ios');
    if (!device) throw new Error('The mirrored iPhone is no longer available.');
    return this.inputSize(device);
  }

  bleReadyFor(deviceId: string | null): boolean {
    return Boolean(deviceId && this.bleHid.ready && this.bleBinding?.phone === deviceId &&
      this.bleBinding.central === this.bleHid.centralId);
  }

  async bindBleHid(deviceId: string, central: string): Promise<BleHidStatus> {
    const device = this.activeDevice;
    if (!device || device.id !== deviceId || device.isDemo || device.platform !== 'ios' ||
        device.status !== 'online' || device.id.startsWith('ios:esp32:') ||
        !central || central !== this.bleHid.centralId) {
      throw new Error('Select the connected iPhone and pair exactly one BLE device before binding.');
    }
    this.bleBinding = { phone: deviceId, central };
    await this.refreshDevices();
    return this.bleHidStatus();
  }

  async bleHidStatus(): Promise<BleHidStatus> {
    return { ...this.bleHid.status(), centralId: this.bleHid.centralId,
      boundDeviceId: this.bleBinding?.phone ?? null };
  }

  async bleHidStart(deviceName?: string): Promise<BleHidStatus> {
    const st = await this.bleHid.start(deviceName);
    await this.refreshDevices();
    this.emitState();
    return st;
  }

  async bleHidStop(): Promise<BleHidStatus> {
    this.bleBinding = null;
    await this.bleHid.stop();
    const st = this.bleHid.status();
    await this.refreshDevices();
    this.emitState();
    return st;
  }

  airplayStatus(): AirPlayStatus {
    return (
      this.mirrorController?.airplayStatus() ?? {
        available: false,
        binaryPath: null,
        running: false,
        receiverName: 'PhoneExplorer',
        hint: 'Install an external AirPlay receiver (brew install uxplay) or connect an ESP32-S3.',
      }
    );
  }

  /** Resolves an optional target deviceId/serial, switching active device if needed. */
  async resolveTargetDevice(deviceId?: string): Promise<void> {
    const target = deviceId?.trim();
    if (!target) return;
    const match = this.devices.find(
      (candidate) => candidate.id === target || candidate.serial === target,
    );
    if (!match) {
      throw new Error(`Unknown device "${target}". Call phone_status to list connected devices.`);
    }
    if (match.status !== 'online') {
      throw new Error(`Device "${match.name}" is ${match.status}. Reconnect it and try again.`);
    }
    if (this.activeId !== match.id) {
      await this.selectDevice(match.id);
    }
    if (this.activeDevice?.id !== match.id || this.activeDevice.status !== 'online') {
      throw new BridgeRequestError('Target device is no longer available.', 409);
    }
  }

  setBridgePort(port: number): void {
    this.remoteBridge.setBridgePort(port);
  }

  verifyRemoteToken(token: string): boolean {
    return this.remoteBridge.verifyToken(token);
  }

  async remoteStatus(): Promise<RemoteBridgeStatus> {
    return await this.remoteBridge.status();
  }

  async remoteEnable(options?: { httpsPort?: number; ttlHours?: number }): Promise<RemoteBridgeStatus> {
    const st = await this.remoteBridge.enable(options);
    this.log('success', 'Tailscale remote MCP enabled', st.mcpUrl ?? undefined);
    this.emitState();
    return st;
  }

  async remoteDisable(): Promise<RemoteBridgeStatus> {
    const st = await this.remoteBridge.disable();
    this.log('info', 'Tailscale remote MCP disabled');
    this.emitState();
    return st;
  }

  async remoteRotateToken(ttlHours?: number): Promise<RemoteBridgeStatus> {
    const st = await this.remoteBridge.rotateToken(ttlHours);
    this.log('info', 'Tailscale remote token rotated');
    return st;
  }

  async runParityAudit(request: ParityAuditRequest): Promise<ParityAuditReport> {
    return await runParityAudit(this, request);
  }

  private cropPreview(
    full: ReturnType<typeof nativeImage.createFromBuffer>,
    bounds: { x: number; y: number; width: number; height: number },
    imageSize: { width: number; height: number },
  ): string | undefined {
    try {
      if (full.isEmpty()) return undefined;
      const pad = Math.max(24, Math.round(Math.max(bounds.width, bounds.height) * 0.4));
      const x = Math.max(0, Math.round(bounds.x - pad));
      const y = Math.max(0, Math.round(bounds.y - pad));
      const width = Math.max(16, Math.min(imageSize.width - x, Math.round(bounds.width + pad * 2)));
      const height = Math.max(16, Math.min(imageSize.height - y, Math.round(bounds.height + pad * 2)));
      const scaled = full
        .crop({ x, y, width, height })
        .resize({ width: Math.min(480, width), quality: 'good' });
      return `data:image/jpeg;base64,${scaled.toJPEG(78).toString('base64')}`;
    } catch {
      return undefined;
    }
  }

  private async dumpAndroidHierarchyXml(serial: string): Promise<string> {
    const fastXml = await this.artemisHelper.dumpXml(serial);
    if (fastXml) return fastXml;
    if (this.artemisBusySerials.has(serial)) {
      throw new Error(
        'ARTEMIS is driving this phone and the Accessibility Helper did not answer. Wait for the task to finish or stop it before dumping via UIAutomator.',
      );
    }
    const inline = await this.adb
      .text(serial, ['exec-out', 'uiautomator', 'dump', '/dev/tty'], 30_000)
      .catch(() => '');
    if (/<hierarchy[\s>]/.test(inline)) return inline;
    const remote = `/sdcard/phoneexplorer-audit-${Date.now()}.xml`;
    await this.adb.text(serial, ['shell', 'uiautomator', 'dump', remote], 30_000);
    try {
      return await this.adb.text(serial, ['exec-out', 'cat', remote], 20_000);
    } finally {
      void this.adb.text(serial, ['shell', 'rm', '-f', remote], 5_000).catch(() => undefined);
    }
  }

  private cdpTransport(serial: string): CdpAdbTransport {
    return {
      listDevtoolsUnixSockets: () => this.adb.listDevtoolsUnixSockets(serial),
      forward: (_serial, localPort, remote) => this.adb.forward(serial, localPort, remote),
      removeForward: (_serial, localPort) => this.adb.removeForward(serial, localPort),
    };
  }

  async cdpTargets(options: { socket?: string } = {}) {
    const device = this.activeOnlineAndroid();
    return await listAndroidCdpTargets({
      serial: device.serial,
      transport: this.cdpTransport(device.serial),
      socket: options.socket,
    });
  }

  async cdpInspect(
    options: {
      urlFilter?: string;
      socket?: string;
      targetId?: string;
      expression?: string;
      observeMs?: number;
    } = {},
  ) {
    const device = this.activeOnlineAndroid();
    const session = await connectAndroidCdp({
      serial: device.serial,
      transport: this.cdpTransport(device.serial),
      urlFilter: options.urlFilter,
      socket: options.socket,
      targetId: options.targetId,
    });
    try {
      if (options.observeMs && options.observeMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.observeMs));
      }
      const dom = await session.domMetrics();
      const evalResult = options.expression
        ? await session.evaluate(options.expression, true)
        : undefined;
      return {
        target: session.target,
        socket: session.socket,
        dom,
        evalResult,
        diagnostics: session.snapshotDiagnostics(),
      };
    } finally {
      await session.close();
    }
  }

  async runAudit(
    spec: AuditSpec,
    options: {
      outputDir?: string;
      skipBackend?: boolean;
      saveToLibrary?: boolean;
      loop?: AuditLoopOptions & { enabled?: boolean };
    } = {},
  ): Promise<{
    report: AuditReport;
    loop: AuditLoopSummary | null;
    published: PublishedAuditArtefact | null;
  }> {
    const device = this.activeOnlinePhone();
    const serial = device.serial;
    const isAndroid = device.platform === 'android';
    const saveToLibrary = options.saveToLibrary ?? true;
    const tempOutDir =
      !options.outputDir && saveToLibrary ? join(tmpdir(), `phoneexplorer-audit-${Date.now()}`) : undefined;
    const effectiveOutDir = options.outputDir || tempOutDir;
    const iosInput = isAndroid ? null : this.automationInput();

    const runtime: AuditRuntime = {
      serial,
      outputDir: effectiveOutDir,
      skipBackend: isAndroid ? options.skipBackend : true,
      launch: async (packageId) => {
        if (isAndroid) await this.adb.launch(serial, packageId);
        else await iosInput!.openApp(packageId);
      },
      openUrl: (url) => (isAndroid ? this.adb.openUrl(serial, url) : this.openUrlOnPhone(url)),
      tap: async (x, y) => {
        if (isAndroid) {
          await this.adb.tap(serial, x, y);
          return;
        }
        const size = this.gestureSize(device);
        await iosInput!.tap(
          Math.max(0, Math.min(1, x / Math.max(1, size.width))),
          Math.max(0, Math.min(1, y / Math.max(1, size.height))),
        );
      },
      swipe: async (direction) => {
        if (!isAndroid) {
          if (direction === 'up') await iosInput!.swipe(0.5, 0.72, 0.5, 0.28, 300);
          else if (direction === 'down') await iosInput!.swipe(0.5, 0.28, 0.5, 0.72, 300);
          else if (direction === 'left') await iosInput!.swipe(0.82, 0.5, 0.18, 0.5, 300);
          else await iosInput!.swipe(0.18, 0.5, 0.82, 0.5, 300);
          return;
        }
        const sizeOut = await this.adb.text(serial, ['shell', 'wm', 'size'], 8_000).catch(() => '');
        const size = parseWmSize(sizeOut) ?? device.resolution ?? { width: 1080, height: 2400 };
        const cx = Math.round(size.width / 2);
        const cy = Math.round(size.height / 2);
        const dx = Math.round(size.width * 0.35);
        const dy = Math.round(size.height * 0.28);
        if (direction === 'up') await this.adb.swipe(serial, cx, cy + dy, cx, cy - dy, 280);
        else if (direction === 'down') await this.adb.swipe(serial, cx, cy - dy, cx, cy + dy, 280);
        else if (direction === 'left') await this.adb.swipe(serial, cx + dx, cy, cx - dx, cy, 280);
        else await this.adb.swipe(serial, cx - dx, cy, cx + dx, cy, 280);
      },
      screenshot: () => this.captureDevicePng(device),
      ocrScreen: async () => {
        const size = this.gestureSize(device);
        const boxes = await this.ocrCurrentScreen();
        return boxes.map((box) => ({
          text: box.text,
          x: Math.round(box.center.x * size.width),
          y: Math.round(box.center.y * size.height),
        }));
      },
      ...(isAndroid
        ? {
            dumpXml: () => this.dumpAndroidHierarchyXml(serial),
            attachCdp: (urlFilter?: string, socket?: string) =>
              connectAndroidCdp({
                serial,
                transport: this.cdpTransport(serial),
                urlFilter,
                socket,
              }),
          }
        : {}),
    };

    try {
      const useLoop = Boolean(options.loop?.enabled || (options.loop?.maxRuns ?? 1) > 1);
      let report: AuditReport;
      let loopSummary: AuditLoopSummary | null = null;
      if (useLoop) {
        const res = await runAuditLoop(spec, runtime, options.loop);
        report = res.bestReport;
        loopSummary = res.loop;
      } else {
        report = await runAuditSpec(spec, runtime);
      }

      let published: PublishedAuditArtefact | null = null;
      if (saveToLibrary) {
        const libraryRoot = await this.ensureScreenshotDir();
        const artefactRoot = await this.ensureArtefactDir();
        published = await publishAuditToLibrary(report, {
          libraryRoot,
          artefactRoot,
          deviceName: device.name,
        });
        this.emitState();
        this.log(
          report.scorecard.passed ? 'success' : 'warn',
          `Audit artefact saved (${report.scorecard.overall}/10)`,
          published.handoff.artefactHtmlPath,
        );
      }

      return { report, loop: loopSummary, published };
    } finally {
      if (tempOutDir) {
        await fs.rm(tempOutDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  async latestAuditArtefact(specName?: string): Promise<AuditHandoff | null> {
    const artefactRoot = await this.ensureArtefactDir();
    return await loadLatestPublishedAudit({ artefactRoot, specName });
  }

  async listAuditArtefacts(limit?: number): Promise<AuditHandoff[]> {
    const artefactRoot = await this.ensureArtefactDir();
    return await listPublishedAudits({ artefactRoot, limit });
  }

  async visionGroundStatus(): Promise<LocalVisionStatus> {
    return await this.visionGrounder.status();
  }

  beginVisionRun(target: string): Promise<void> {
    const run = this.visionQueue.then(() => {
      const device = this.activeOnlinePhone();
      if (device.id !== target && device.serial !== target) {
        throw new BridgeRequestError('Vision target changed.', 409);
      }
      this.visionGuards.delete(device.id);
    });
    this.visionQueue = run.catch(() => undefined);
    return run;
  }

  visionGround(input: VisionGroundRequest): Promise<VisionGroundResult> {
    const target = this.activeId;
    const run = this.visionQueue.then(() => {
      if (target !== this.activeId) throw new BridgeRequestError('Vision target changed.', 409);
      return this.runVisionGround(input);
    });
    this.visionQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async runVisionGround(input: VisionGroundRequest): Promise<VisionGroundResult> {
    const started = Date.now();
    const device = this.activeOnlinePhone();
    const shotStarted = Date.now();
    const pngBuffer = await this.captureDevicePng(device);
    const screenshotMs = Date.now() - shotStarted;

    const full = nativeImage.createFromBuffer(pngBuffer);
    if (full.isEmpty()) {
      throw new Error('Could not decode screenshot from device.');
    }
    const rawSize = full.getSize();
    const deviceSize = device.resolution ?? rawSize;
    const resized = rawSize.width > 720 ? full.resize({ width: 720, quality: 'good' }) : full;
    const resizedSize = resized.getSize();
    const imageBase64 = resized.toJPEG(82).toString('base64');

    const modelStarted = Date.now();
    const grounded = await this.visionGrounder.ground({
      goal: input.goal,
      imageBase64,
      width: deviceSize.width,
      height: deviceSize.height,
      imageWidth: resizedSize.width,
      imageHeight: resizedSize.height,
      model: input.model,
      provider: input.provider ?? this.settings.visionProvider,
      apiUrl: input.apiUrl ?? (this.settings.visionApiUrl || undefined),
      apiKey: input.apiKey,
    });
    const modelMs = Date.now() - modelStarted;

    const minConfidence = typeof input.minConfidence === 'number' ? input.minConfidence : 0.45;
    const allowDestructive = Boolean(input.allowDestructive);
    const confirmMoney = Boolean(input.confirmMoney);
    const safetyMode: SafetyMode = input.safetyMode ?? this.settings.safetyMode;
    const screenFingerprint = createHash('sha256').update(imageBase64).digest('hex').slice(0, 16);
    const lowConfidence = !grounded.found || grounded.confidence < minConfidence;

    const guard = this.visionGuards.get(device.id) ?? new ActionSafetyGuard();
    this.visionGuards.set(device.id, guard);
    const safetyDecision = grounded.found
      ? guard.evaluate({
          label: grounded.label,
          goal: input.goal,
          mode: safetyMode,
          allowDestructive,
          confirmMoney,
          screenFingerprint,
          modelFlaggedDestructive: grounded.destructive,
        })
      : { allowed: false, category: 'safe' as const, requiresConfirmation: false };

    const safetyBlock =
      grounded.found && (!safetyDecision.allowed || lowConfidence);
    const blockedBySafety = Boolean(input.execute) && safetyBlock;

    let executed = false;
    let hint: string | undefined;
    if (!grounded.found) {
      hint = 'No matching UI element was visible on the current screen.';
    } else if (!safetyDecision.allowed) {
      hint = safetyDecision.message;
    } else if (lowConfidence) {
      hint = `Confidence ${Math.round(grounded.confidence * 100)}% is below the ${Math.round(minConfidence * 100)}% threshold.`;
    }

    if (input.execute && !blockedBySafety && grounded.found && grounded.pixel) {
      if (device.id !== this.activeId) throw new BridgeRequestError('Vision target changed.', 409);
      if (this.artemisBusySerials.has(device.serial)) {
        throw new Error('Stop the active ARTEMIS task before sending Vision taps.');
      }
      const nx = grounded.pixel.x / Math.max(1, deviceSize.width);
      const ny = grounded.pixel.y / Math.max(1, deviceSize.height);
      if (this.mirrorController?.isActiveFor(device.id)) {
        await this.mirrorController.tap(nx, ny, deviceSize.width, deviceSize.height);
      } else if (device.platform === 'android') {
        await this.adb.tap(device.serial, grounded.pixel.x, grounded.pixel.y);
      } else {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.tap(nx, ny);
        } else if (this.bleReadyFor(device.id)) {
          await this.bleHid.tap(nx, ny);
        } else if (this.ios.canTap) {
          const pts = this.inputSize(device);
          await this.ios.tap(device.serial, nx * pts.width, ny * pts.height);
        } else {
          throw new Error('No iPhone touch transport is active (ESP32, BLE HID, or idb).');
        }
      }
      guard.recordExecuted({
        label: grounded.label,
        category: safetyDecision.category,
        screenFingerprint,
      });
      executed = true;
      this.log(
        'info',
        'Local Vision tapped',
        `${grounded.label} (${grounded.pixel.x}, ${grounded.pixel.y})`,
      );
    }

    let preview: string | undefined;
    if (input.includeImage !== false && grounded.bounds) {
      const scaleX = rawSize.width / Math.max(1, deviceSize.width);
      const scaleY = rawSize.height / Math.max(1, deviceSize.height);
      preview = this.cropPreview(
        full,
        {
          x: Math.round(grounded.bounds.x * scaleX),
          y: Math.round(grounded.bounds.y * scaleY),
          width: Math.round(grounded.bounds.width * scaleX),
          height: Math.round(grounded.bounds.height * scaleY),
        },
        rawSize,
      );
    }

    return {
      ok: grounded.found,
      goal: input.goal,
      model: grounded.model,
      found: grounded.found,
      label: grounded.label,
      reason: grounded.reason,
      confidence: grounded.confidence,
      destructive: grounded.destructive || safetyDecision.category === 'destructive',
      blockedBySafety,
      safetyMode,
      safetyCategory: safetyDecision.category,
      ...(safetyDecision.blockedReason ? { blockedReason: safetyDecision.blockedReason } : {}),
      executed,
      pixel: grounded.pixel,
      normalized: grounded.normalized,
      bounds: grounded.bounds,
      device: {
        serial: device.serial,
        name: device.name,
        width: deviceSize.width,
        height: deviceSize.height,
      },
      timings: {
        screenshotMs,
        modelMs,
        totalMs: Date.now() - started,
      },
      ...(preview ? { preview } : {}),
      ...(hint ? { hint } : {}),
      ...(!grounded.found ? { error: hint } : {}),
    };
  }

  private syncArtemisBusy(status: ArtemisDaemonStatus): void {
    this.artemisBusySerials.clear();
    if (!status.running) return;
    for (const task of status.activeTasks) {
      if (task.deviceId) this.artemisBusySerials.add(task.deviceId);
    }
  }

  async artemisStatus(): Promise<ArtemisDaemonStatus> {
    const base = await this.artemis.getStatus();
    this.syncArtemisBusy(base);
    const active = this.activeDevice;
    const helper =
      active && !active.isDemo && active.platform === 'android' && active.status === 'online'
        ? await this.artemisHelper.status(active.serial).catch(() => null)
        : null;
    return { ...base, helper };
  }

  async artemisStartDaemon(): Promise<ArtemisDaemonStatus> {
    const started = await this.artemis.startDaemon();
    this.log('info', 'ARTEMIS daemon ready', started.baseUrl);
    return await this.artemisStatus();
  }

  async artemisStopDaemon(): Promise<{ stopped: boolean }> {
    this.artemisBusySerials.clear();
    const res = await this.artemis.stopDaemon();
    if (res.stopped) this.log('info', 'ARTEMIS daemon stopped');
    return res;
  }

  async artemisInstallHelper(): Promise<ArtemisHelperStatus> {
    const device = this.activeOnlineAndroid();
    await this.artemis.installHelper(device.serial);
    const helperStatus = await this.artemisHelper.status(device.serial);
    this.log(
      'success',
      'ARTEMIS Accessibility Helper ready',
      `v${helperStatus.versionCode ?? '?'} on ${device.serial}`,
    );
    return helperStatus;
  }

  async artemisRun(input: ArtemisRunRequest): Promise<ArtemisRunResponse> {
    const device = this.activeOnlineAndroid();
    if (this.phoneRecording && this.phoneRecording.serial === device.serial) {
      throw new Error('Stop the active PhoneExplorer recording before starting ARTEMIS.');
    }
    const current = await this.artemis.getStatus();
    if (!current.reachable) {
      await this.artemis.startDaemon();
    }
    this.artemisBusySerials.add(device.serial);
    try {
      const response = await this.artemis.runTask({
        ...input,
        deviceSerial: device.serial,
      });
      if (!response.ok) {
        this.artemisBusySerials.delete(device.serial);
        this.log('warn', 'ARTEMIS rejected task', response.error ?? response.status);
      } else {
        this.log('info', 'ARTEMIS started', `${response.profile} · ${response.goal}`);
      }
      return response;
    } catch (error) {
      this.artemisBusySerials.delete(device.serial);
      throw error;
    }
  }

  async artemisStop(sessionId?: string): Promise<{ ok: boolean; status: string; sessionId?: string | null }> {
    const device = this.activeDevice;
    const serial = device && !device.isDemo && device.platform === 'android' ? device.serial : undefined;
    const result = await this.artemis.stopTask({ sessionId, deviceId: serial });
    if (serial) this.artemisBusySerials.delete(serial);
    this.log('info', 'ARTEMIS task stopped', sessionId ?? result.status);
    return result;
  }

  async artemisSession(sessionId: string): Promise<ArtemisSessionSummary> {
    const summary = await this.artemis.getSession(sessionId);
    const terminal = new Set(['completed', 'failed', 'stopped', 'error', 'cancelled', 'idle']);
    if (summary.deviceSerial && terminal.has(summary.status.toLowerCase())) {
      this.artemisBusySerials.delete(summary.deviceSerial);
    }
    return summary;
  }

  async restartAndroidApp(packageName: string): Promise<void> {
    const device = this.activeDevice;
    if (!device || device.platform !== 'android' || device.isDemo) {
      throw new Error('Connect a real Android phone first.');
    }
    if (!/^[a-zA-Z0-9_.]+$/.test(packageName)) throw new Error('Invalid Android package name.');
    await this.adb.text(device.serial, ['shell', 'am', 'force-stop', packageName], 10_000);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await this.adb.text(
      device.serial,
      ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
      12_000,
    );
  }

  async capturePhoneScreen(request: ScreenshotRequest): Promise<Screenshot> {
    const device = this.activeDevice;
    if (!device || device.isDemo) {
      throw new Error('Connect a real phone to capture its screen.');
    }
    const png = await this.captureDevicePng(device);
    return this.captureScreenshot({
      ...request,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      quiet: request.quiet ?? true,
    });
  }

  async ocrScreenshot(id: string): Promise<OcrBox[]> {
    const path = await this.screenshotPath(id);
    const image = nativeImage.createFromPath(path);
    if (image.isEmpty()) throw new Error('The screenshot could not be read for OCR.');
    const size = image.getSize();
    return this.ocr.recognize(path, size.width, size.height);
  }

  async dumpAndroidUi(): Promise<PhoneUiNode[]> {
    const device = this.activeDevice;
    if (!device || device.platform !== 'android') {
      throw new Error('Select a connected Android phone to inspect its UI.');
    }
    if (device.isDemo) throw new Error('The UI walkthrough needs a real Android phone.');
    const remote = `/sdcard/phoneexplorer-window-${Date.now()}.xml`;
    await this.adb.text(device.serial, ['shell', 'uiautomator', 'dump', remote], 20_000);
    let xml: string;
    try {
      xml = await this.adb.text(device.serial, ['exec-out', 'cat', remote], 20_000);
    } finally {
      void this.adb.text(device.serial, ['shell', 'rm', '-f', remote], 5_000).catch(() => undefined);
    }
    const resolution = device.resolution ?? this.frameSize;
    if (!resolution) throw new Error('The phone did not report its resolution.');
    const nodes: PhoneUiNode[] = [];
    const pattern = /<node\b([^>]*)\/?>/g;
    let match: RegExpExecArray | null;
    let index = 0;
    const decode = (value: string): string =>
      value
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&');
    while ((match = pattern.exec(xml))) {
      const attrs = match[1];
      const attr = (name: string): string => {
        const found = new RegExp(`${name}="([^"]*)"`).exec(attrs);
        return found ? decode(found[1]) : '';
      };
      const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr('bounds'));
      if (!bounds) continue;
      const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
      const width = x2 - x1;
      const height = y2 - y1;
      if (width <= 0 || height <= 0) continue;
      const text = attr('text').trim();
      const desc = attr('content-desc').trim();
      const resource = attr('resource-id').trim();
      const role = attr('class').split('.').pop() ?? '';
      const label = text || desc || resource || role || `node-${index}`;
      nodes.push({
        id: resource || desc || text || `node-${index}`,
        label: label.slice(0, 120),
        role,
        packageName: attr('package'),
        bounds: { x: x1, y: y1, width, height },
        center: {
          x: (x1 + width / 2) / resolution.width,
          y: (y1 + height / 2) / resolution.height,
        },
        clickable: attr('clickable') === 'true',
        enabled: attr('enabled') === 'true',
        selected: attr('selected') === 'true',
        scrollable: attr('scrollable') === 'true',
      });
      index += 1;
    }
    if (nodes.length === 0) throw new Error('The phone returned an empty UI tree.');
    return nodes;
  }

  /** Grab a live PNG from the active WebCodecs mirror first (~40ms), else adb / ios bridge. */
  private async captureDevicePng(device: DeviceInfo): Promise<Buffer> {
    if (this.mirrorController?.isActiveFor(device.id)) {
      const grabbed = await this.mirrorController.grabFrame().catch(() => null);
      if (grabbed && grabbed.png.length > 500) {
        return grabbed.png;
      }
    }
    if (device.platform === 'android') {
      const result = await this.adb.run(['-s', device.serial, 'exec-out', 'screencap', '-p'], 20_000);
      if (result.stdout.length < 1_000) throw new Error('The phone returned an empty screenshot.');
      return result.stdout;
    }
    if (this.ios.canScreenshot && !device.id.startsWith('ios:esp32:')) {
      return await this.ios.screenshot(device.serial);
    }
    throw new Error(
      'Start Live Mirror (ESP32-S3 or AirPlay) or connect USB iPhone with libimobiledevice/idb to read the iPhone screen.',
    );
  }

  /** Raw PNG of the active real screen, without touching the Library. */
  private async activeScreenPng(): Promise<Buffer> {
    const device = this.activeDevice;
    if (!device || device.isDemo) {
      throw new Error('Connect a real phone to read its screen.');
    }
    return await this.captureDevicePng(device);
  }

  /** OCR of what is on screen right now; used when the UI tree hides text. */
  async ocrCurrentScreen(): Promise<OcrBox[]> {
    const png = await this.activeScreenPng();
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) throw new Error('The phone screenshot could not be decoded for OCR.');
    const path = join(app.getPath('temp'), `phoneexplorer-ocr-${process.pid}-${Date.now()}.png`);
    await fs.writeFile(path, png);
    try {
      const size = image.getSize();
      return await this.ocr.recognize(path, size.width, size.height);
    } finally {
      await fs.rm(path, { force: true }).catch(() => undefined);
    }
  }

  /**
   * A downscaled JPEG of the live screen for an agent to look at. It is not
   * saved to the Library, so looping agents do not flood the user's folders.
   */
  async viewScreen(maxWidth: number): Promise<{ image: string; width: number; height: number }> {
    const image = nativeImage.createFromBuffer(await this.activeScreenPng());
    if (image.isEmpty()) throw new Error('The phone screenshot could not be decoded.');
    const size = image.getSize();
    const scaled = size.width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image;
    const out = scaled.getSize();
    return {
      image: `data:image/jpeg;base64,${scaled.toJPEG(70).toString('base64')}`,
      width: out.width,
      height: out.height,
    };
  }

  /** Open a web URL or app deep link on the active phone. Throws on failure. */
  async openUrlOnPhone(url: string): Promise<void> {
    const device = this.activeDevice;
    if (!device || device.isDemo) throw new Error('Connect a real phone to open links.');
    if (device.platform === 'android') await this.adb.openUrl(device.serial, url);
    else await this.ios.openUrl(device.serial, url);
    this.log('info', 'Link opened', url);
  }

  /**
   * Input for agent automation. The UI handlers (tap, swipe, …) report
   * failures as toasts; these throw instead, so a flow stops at the step that
   * failed rather than reporting it as passed.
   */
  automationInput(): AutomationInput {
    const realDevice = (): DeviceInfo => {
      const device = this.activeDevice;
      if (!device || device.isDemo) {
        throw new Error('Automation needs a connected physical phone.');
      }
      if (!device.capabilities.input) throw new Error(`${device.name} does not accept input.`);
      return device;
    };
    return {
      tap: async (nx, ny) => {
        const device = realDevice();
        if (this.mirrorController?.isActiveFor(device.id)) {
          const size = this.gestureSize(device);
          await this.mirrorController.tap(nx, ny, size.width, size.height);
          return;
        }
        if (device.platform === 'android') {
          const point = this.toDevicePoint(nx, ny);
          await this.adb.tap(device.serial, point.x, point.y);
          return;
        }
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.tap(nx, ny);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.tap(nx, ny);
          return;
        }
        const point = this.toDevicePoint(nx, ny);
        await this.ios.tap(device.serial, point.x, point.y);
      },
      longPress: async (nx, ny, durationMs = 700) => {
        const device = realDevice();
        if (this.mirrorController?.isActiveFor(device.id)) {
          const size = this.gestureSize(device);
          await this.mirrorController.longPress(nx, ny, durationMs, size.width, size.height);
          return;
        }
        if (device.platform === 'android') {
          const point = this.toDevicePoint(nx, ny);
          await this.adb.swipe(device.serial, point.x, point.y, point.x, point.y, durationMs);
          return;
        }
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.longPress(nx, ny, durationMs);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.longPress(nx, ny, durationMs);
          return;
        }
        const point = this.toDevicePoint(nx, ny);
        await this.ios.swipe(device.serial, point.x, point.y, point.x, point.y, durationMs);
      },
      swipe: async (x1, y1, x2, y2, durationMs = 320) => {
        const device = realDevice();
        if (this.mirrorController?.isActiveFor(device.id)) {
          const size = this.gestureSize(device);
          await this.mirrorController.swipe(x1, y1, x2, y2, durationMs, size.width, size.height);
          return;
        }
        if (device.platform === 'android') {
          const start = this.toDevicePoint(x1, y1);
          const end = this.toDevicePoint(x2, y2);
          await this.adb.swipe(device.serial, start.x, start.y, end.x, end.y, durationMs);
          return;
        }
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.swipe(x1, y1, x2, y2, durationMs);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.swipe(x1, y1, x2, y2, durationMs);
          return;
        }
        const start = this.toDevicePoint(x1, y1);
        const end = this.toDevicePoint(x2, y2);
        await this.ios.swipe(device.serial, start.x, start.y, end.x, end.y, durationMs);
      },
      press: async (key) => {
        const device = realDevice();
        if (this.mirrorController?.isActiveFor(device.id)) {
          await this.mirrorController.press(key);
          return;
        }
        if (device.platform === 'android') {
          await this.adb.key(device.serial, KEYCODES[key]);
          return;
        }
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.press(key);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.press(key);
          return;
        }
        const size = this.inputSize(device);
        if (key === 'home') {
          await this.ios.swipe(device.serial, size.width / 2, size.height * 0.985, size.width / 2, size.height * 0.58, 220);
          return;
        }
        if (key === 'back') {
          await this.ios.swipe(device.serial, Math.max(2, size.width * 0.015), size.height / 2, size.width * 0.42, size.height / 2, 200);
          return;
        }
        throw new Error(`Key "${key}" is not supported on this iOS bridge.`);
      },
      typeText: async (text) => {
        const device = realDevice();
        if (this.mirrorController?.isActiveFor(device.id)) {
          await this.mirrorController.typeText(text);
          return;
        }
        if (device.platform === 'android') {
          await this.adb.typeText(device.serial, text);
          return;
        }
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.typeText(text);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.typeText(text);
          return;
        }
        throw new Error('iPhone text input requires an ESP32-S3 or macOS BLE HID connection.');
      },
      openApp: async (packageId) => {
        const device = realDevice();
        const catalog = CATALOG.find((app) => app.id === packageId) ?? findAppByPackage(packageId);
        if (device.platform === 'android') {
          await this.adb.launch(device.serial, catalog?.androidPackage ?? packageId);
          return;
        }
        if (!this.ios.canLaunch) {
          throw new Error('App launch on iOS requires idb or Xcode devicectl.');
        }
        await this.ios.launch(device.serial, catalog?.iosBundleId ?? packageId);
      },
    };
  }

  /** Identifies the active device, so cached element refs can be tied to it. */
  activeDeviceKey(): string | null {
    const device = this.activeDevice;
    return device ? `${device.id}:${device.serial}` : null;
  }

  async captureScreenshot(request: ScreenshotRequest): Promise<Screenshot> {
    let image: ReturnType<typeof nativeImage.createFromBuffer> | null = null;
    if (request.dataUrl) {
      const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(request.dataUrl);
      if (!match) throw new Error('The screenshot data is not a PNG or JPEG.');
      image = nativeImage.createFromBuffer(Buffer.from(match[1], 'base64'));
    } else if (request.fullWindow) {
      const window = this.options.getWindow();
      if (!window || window.isDestroyed()) throw new Error('The app window is not available.');
      image = await window.webContents.capturePage();
    } else if (request.rect) {
      const window = this.options.getWindow();
      if (!window || window.isDestroyed()) throw new Error('The app window is not available.');
      const [contentWidth, contentHeight] = window.getContentSize();
      const x = Math.max(0, Math.min(contentWidth - 1, Math.round(request.rect.x)));
      const y = Math.max(0, Math.min(contentHeight - 1, Math.round(request.rect.y)));
      const width = Math.max(1, Math.min(contentWidth - x, Math.round(request.rect.width)));
      const height = Math.max(1, Math.min(contentHeight - y, Math.round(request.rect.height)));
      if (width < 2 || height < 2) throw new Error('The phone screen is not visible.');
      image = await window.webContents.capturePage({ x, y, width, height });
    }
    if (!image || image.isEmpty()) {
      throw new Error('The screenshot came back empty.');
    }

    const root = await this.ensureScreenshotDir();
    const now = new Date();
    const day = dayFolder(now);
    const dir = join(root, day);
    await fs.mkdir(dir, { recursive: true });
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
      String(now.getMilliseconds()).padStart(3, '0'),
    ].join('-');
    let file = `PhoneExplorer-${stamp}.png`;
    let suffix = 1;
    while (await fs.stat(join(dir, file)).then(() => true).catch(() => false)) {
      file = `PhoneExplorer-${stamp}-${suffix}.png`;
      suffix += 1;
    }
    const id = `${day}/${file}`;
    const path = join(dir, file);
    await fs.writeFile(path, image.toPNG());
    const device = this.activeDevice;
    const labelled = request.label?.trim();
    const meta: StoredScreenshot = {
      id,
      createdAt: now.getTime(),
      width: image.getSize().width,
      height: image.getSize().height,
      deviceName: labelled || device?.name || 'App screen',
      platform: request.fullWindow ? null : (device?.platform ?? null),
      caption: request.caption?.trim() || undefined,
      group: request.group?.trim() || undefined,
    };
    await this.withIndexLock(async () => {
      const index = await this.readScreenshotIndex(root);
      await this.writeScreenshotIndex(root, [
        meta,
        ...index.items.filter((item) => item.id !== id),
      ]);
    });
    if (!request.quiet) {
      this.log('success', 'Screenshot saved', path);
      this.toast('success', 'Screenshot saved', path);
    }
    const shot = this.screenshotFromPath(path, meta);
    if (!shot) throw new Error('The screenshot could not be read back.');
    return shot;
  }

  private async screenshotPath(id: string): Promise<string> {
    if (!/^(?:\d{4}-\d{2}-\d{2}\/)?[A-Za-z0-9._-]+\.png$/i.test(id)) {
      throw new Error('Invalid screenshot name.');
    }
    const dir = await this.ensureScreenshotDir();
    return join(dir, id);
  }

  async loadScreenshot(id: string): Promise<string> {
    const data = await fs.readFile(await this.screenshotPath(id));
    return `data:image/png;base64,${data.toString('base64')}`;
  }

  async deleteScreenshot(id: string): Promise<void> {
    const path = await this.screenshotPath(id);
    await fs.unlink(path);
    this.forgetThumbnail(path);
    const root = await this.ensureScreenshotDir();
    await this.withIndexLock(async () => {
      const index = await this.readScreenshotIndex(root);
      await this.writeScreenshotIndex(root, index.items.filter((item) => item.id !== id));
    });
    this.log('info', 'Screenshot deleted', path);
  }

  async revealScreenshot(id: string): Promise<void> {
    shell.showItemInFolder(await this.screenshotPath(id));
  }

  async revealScreenshotsFolder(): Promise<void> {
    const dir = await this.ensureScreenshotDir();
    await shell.openPath(dir);
  }

  // -------------------------------------------------------------------------
  // Artefacts
  // -------------------------------------------------------------------------

  private async ensureArtefactDir(): Promise<string> {
    if (this.artefactRoot) return this.artefactRoot;
    const shots = await this.ensureScreenshotDir();
    const preferred =
      process.env.PHONEEXPLORER_ARTEFACT_DIR || join(shots, 'Artefacts');
    try {
      await fs.mkdir(preferred, { recursive: true });
      this.artefactRoot = preferred;
      return preferred;
    } catch {
      const fallback = join(this.options.dataDir, 'artefacts');
      await fs.mkdir(fallback, { recursive: true });
      this.artefactRoot = fallback;
      return fallback;
    }
  }

  async saveArtefact(input: ArtefactInput): Promise<ArtefactDocument> {
    const sections = input.sections
      .filter((section) => /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(section.image))
      .slice(0, 80)
      .map((section, index) => ({
        id: section.id || `view-${index + 1}`,
        title: section.title.slice(0, 120),
        description: section.description.slice(0, 500),
        image: section.image,
      }));
    if (sections.length === 0) throw new Error('The walkthrough has no screenshots.');
    const createdAt = Date.now();
    const base = await this.ensureArtefactDir();
    const dir = join(base, dayFolder(new Date(createdAt)));
    await fs.mkdir(dir, { recursive: true });
    const doc: ArtefactDocument = {
      version: 1,
      title: input.title.slice(0, 120),
      subtitle: input.subtitle.slice(0, 300),
      deviceName: input.deviceName.slice(0, 120),
      sections,
      createdAt,
      folder: dir,
    };
    const jsonPath = join(dir, 'artefact.json');
    const htmlPath = join(dir, 'artefact.html');
    await fs.writeFile(jsonPath, JSON.stringify(doc, null, 2), 'utf8');
    await fs.writeFile(htmlPath, artefactHtml(doc, createdAt), 'utf8');
    this.log('success', 'Artefact document saved', htmlPath);
    if (!input.quiet) {
      this.toast('success', 'Artefacts document ready', `${sections.length} views · Artefacts tab`);
    }
    return doc;
  }

  private async artefactDirectories(base: string): Promise<string[]> {
    const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
    return [
      base,
      ...entries
        .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
        .map((entry) => join(base, entry.name)),
    ];
  }

  async getArtefact(): Promise<ArtefactDocument | null> {
    const base = await this.ensureArtefactDir();
    const dirs = await this.artefactDirectories(base);
    let newest: ArtefactDocument | null = null;
    for (const dir of dirs) {
      try {
        const raw = await fs.readFile(join(dir, 'artefact.json'), 'utf8');
        const parsed = JSON.parse(raw) as Partial<ArtefactDocument>;
        if (
          parsed.version !== 1 ||
          typeof parsed.title !== 'string' ||
          typeof parsed.createdAt !== 'number' ||
          !Array.isArray(parsed.sections)
        ) {
          continue;
        }
        const doc: ArtefactDocument = {
          version: 1,
          title: parsed.title,
          subtitle: typeof parsed.subtitle === 'string' ? parsed.subtitle : '',
          deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : 'Device',
          sections: parsed.sections.filter(
            (section): section is ArtefactDocument['sections'][number] =>
              Boolean(section) &&
              typeof section.id === 'string' &&
              typeof section.title === 'string' &&
              typeof section.description === 'string' &&
              typeof section.image === 'string',
          ),
          createdAt: parsed.createdAt,
          folder: dir,
        };
        if (!newest || doc.createdAt > newest.createdAt) newest = doc;
      } catch {
        // Try the next dated folder.
      }
    }
    return newest;
  }

  private async currentArtefactDir(): Promise<string> {
    const doc = await this.getArtefact();
    if (doc) return doc.folder;
    const base = await this.ensureArtefactDir();
    const dir = join(base, dayFolder());
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  async openArtefact(): Promise<void> {
    const dir = await this.currentArtefactDir();
    const error = await shell.openPath(join(dir, 'artefact.html'));
    if (error) throw new Error(error);
  }

  async revealArtefact(): Promise<void> {
    await shell.openPath(await this.currentArtefactDir());
  }

  // -------------------------------------------------------------------------
  // Input
  // -------------------------------------------------------------------------

  private gestureSize(device: DeviceInfo): { width: number; height: number } {
    // scrcpy coordinates are device pixels. The preview frame may be resized
    // (720 px wide) or rotated, so never use its pixel dimensions here.
    let width = device.resolution?.width ?? this.frameSize?.width ?? 1080;
    let height = device.resolution?.height ?? this.frameSize?.height ?? 2400;
    if (this.frameSize && this.frameSize.width > this.frameSize.height && width < height) {
      [width, height] = [height, width];
    }
    return { width, height };
  }

  private inputSize(device: DeviceInfo): { width: number; height: number } {
    if (device.platform === 'ios') {
      const points = this.iosPointSizes.get(device.serial);
      if (points) {
        if (this.frameSize && this.frameSize.width > this.frameSize.height && points.width < points.height) {
          return { width: points.height, height: points.width };
        }
        return points;
      }
      if (this.frameSize) {
        return {
          width: Math.round(this.frameSize.width / 3),
          height: Math.round(this.frameSize.height / 3),
        };
      }
    }
    return this.gestureSize(device);
  }

  private toDevicePoint(
    nx: number,
    ny: number,
  ): { x: number; y: number } {
    const device = this.activeDevice;
    if (!device) return { x: 0, y: 0 };
    if (device.isDemo) {
      return { x: clamp(nx, 0, 1) * DEMO_WIDTH, y: clamp(ny, 0, 1) * DEMO_HEIGHT };
    }
    let width = device.resolution?.width ?? this.frameSize?.width ?? 1080;
    let height = device.resolution?.height ?? this.frameSize?.height ?? 1920;
    if (device.platform === 'ios') {
      const points = this.iosPointSizes.get(device.serial);
      if (points) {
        width = points.width;
        height = points.height;
      } else if (this.frameSize) {
        width = Math.round(this.frameSize.width / 3);
        height = Math.round(this.frameSize.height / 3);
      }
    }
    // If the phone is rotated, the screen resolution is swapped relative to
    // the portrait value reported by the platform.
    if (this.frameSize && this.frameSize.width > this.frameSize.height && width < height) {
      [width, height] = [height, width];
    }
    return { x: clamp(nx, 0, 1) * width, y: clamp(ny, 0, 1) * height };
  }

  async tap(nx: number, ny: number): Promise<void> {
    const device = this.activeDevice;
    if (!device || !device.capabilities.input) {
      this.toast('error', 'Touch is unavailable', device?.hint ?? 'Select an interactive device first.');
      return;
    }
    const point = this.toDevicePoint(nx, ny);
    try {
      if (device.isDemo) {
        const demo = this.activeDemo;
        if (demo?.tap(point.x, point.y)) this.sendDemoFrame(true);
      } else if (device.platform === 'android') {
        await this.adb.tap(device.serial, point.x, point.y);
      } else {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) await esp32.tap(nx, ny);
        else if (this.bleReadyFor(device.id)) await this.bleHid.tap(nx, ny);
        else await this.ios.tap(device.serial, point.x, point.y);
      }
    } catch (error) {
      this.log('error', 'Tap failed', messageOf(error));
      this.toast('error', 'Tap failed', messageOf(error));
    }
  }

  async longPress(nx: number, ny: number, durationMs = 700): Promise<void> {
    const device = this.activeDevice;
    if (!device || !device.capabilities.input) return;
    if (device.isDemo) {
      this.demoGestureNotice(
        'longpress',
        'Long-press is not simulated',
        'The demo screen is static; connect a phone for native gestures.',
      );
      return;
    }
    const point = this.toDevicePoint(nx, ny);
    try {
      if (device.platform === 'android') {
        await this.adb.swipe(device.serial, point.x, point.y, point.x, point.y, durationMs);
      } else {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) await esp32.longPress(nx, ny, durationMs);
        else if (this.bleReadyFor(device.id)) await this.bleHid.longPress(nx, ny, durationMs);
        else await this.ios.swipe(device.serial, point.x, point.y, point.x, point.y, durationMs);
      }
    } catch (error) {
      this.log('error', 'Long press failed', messageOf(error));
      this.toast('error', 'Long press failed', messageOf(error));
    }
  }

  async scroll(nx: number, ny: number, deltaX: number, deltaY: number): Promise<void> {
    if (this.scrollBusy) {
      // Trackpads can emit dozens of events per gesture. Keep only the latest
      // delta instead of queueing an adb swipe for every event.
      this.pendingScroll = { nx, ny, deltaX, deltaY };
      return;
    }
    this.scrollBusy = true;
    try {
      await this.scrollNow(nx, ny, deltaX, deltaY);
    } finally {
      this.scrollBusy = false;
      const pending = this.pendingScroll;
      this.pendingScroll = null;
      if (pending) void this.scroll(pending.nx, pending.ny, pending.deltaX, pending.deltaY);
    }
  }

  private async scrollNow(
    nx: number,
    ny: number,
    deltaX: number,
    deltaY: number,
  ): Promise<void> {
    const device = this.activeDevice;
    if (!device || !device.capabilities.input) return;
    if (this.settings.invertScroll) {
      deltaX = -deltaX;
      deltaY = -deltaY;
    }
    if (device.isDemo) {
      const demo = this.activeDemo;
      if (demo?.scroll(deltaX, deltaY)) this.sendDemoFrame(true);
      else {
        this.demoGestureNotice(
          'scroll',
          'Nothing to scroll here',
          'This demo screen has no vertical content.',
        );
      }
      return;
    }
    const size = this.inputSize(device);
    const point = this.toDevicePoint(nx, ny);
    try {
      const distance = clamp(Math.max(Math.abs(deltaX), Math.abs(deltaY)) * 1.2, 100, 460);
      let x1 = point.x;
      let y1 = point.y;
      let x2 = point.x;
      let y2 = point.y;
      if (Math.abs(deltaY) >= Math.abs(deltaX)) {
        const direction = deltaY >= 0 ? 1 : -1;
        y1 = clamp(point.y + (direction * distance) / 2, 1, size.height - 2);
        y2 = clamp(point.y - (direction * distance) / 2, 1, size.height - 2);
      } else {
        const direction = deltaX >= 0 ? 1 : -1;
        x1 = clamp(point.x + (direction * distance) / 2, 1, size.width - 2);
        x2 = clamp(point.x - (direction * distance) / 2, 1, size.width - 2);
      }
      if (device.platform === 'android') {
        await this.adb.swipe(device.serial, x1, y1, x2, y2, 220);
      } else {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.swipe(x1 / size.width, y1 / size.height, x2 / size.width, y2 / size.height, 220);
        } else if (this.bleReadyFor(device.id)) {
          await this.bleHid.swipe(x1 / size.width, y1 / size.height, x2 / size.width, y2 / size.height, 220);
        } else {
          await this.ios.swipe(device.serial, x1, y1, x2, y2, 220);
        }
      }
    } catch (error) {
      this.log('error', 'Scroll failed', messageOf(error));
      this.toast('error', 'Scroll failed', messageOf(error));
    }
  }

  async pinch(nx: number, ny: number, scale: number): Promise<void> {
    const device = this.activeDevice;
    if (!device) return;
    if (device.isDemo) {
      this.demoGestureNotice(
        'pinch',
        'Pinch is not simulated',
        'Multi-touch pinch runs on a real Android phone through scrcpy.',
      );
      return;
    }
    if (device.platform !== 'android') {
      this.toast(
        'info',
        'Pinch needs Android multi-touch',
        'The iPhone bridge injects single touch only; pinch requires WebDriverAgent.',
      );
      return;
    }
    if (!this.androidControl?.ready) {
      this.toast(
        'error',
        'Multi-touch control is not ready',
        'Check Activity for the scrcpy session, then re-select the phone to retry.',
      );
      return;
    }
    const point = this.toDevicePoint(nx, ny);
    const size = this.gestureSize(device);
    try {
      await this.androidControl.pinch(
        point.x,
        point.y,
        clamp(scale, 0.25, 4),
        size.width,
        size.height,
      );
    } catch (error) {
      this.log('error', 'Pinch failed', messageOf(error));
      this.toast('error', 'Pinch failed', messageOf(error));
    }
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs = 320,
  ): Promise<void> {
    const device = this.activeDevice;
    if (!device || !device.capabilities.input) return;
    const start = this.toDevicePoint(x1, y1);
    const end = this.toDevicePoint(x2, y2);
    try {
      if (device.isDemo) {
        const demo = this.activeDemo;
        if (demo?.swipe(start.x, start.y, end.x, end.y)) this.sendDemoFrame(true);
        else this.demoGestureNotice('swipe', 'Nothing to swipe here', 'Try Home or Back.');
      } else if (device.platform === 'android') {
        await this.adb.swipe(device.serial, start.x, start.y, end.x, end.y, durationMs);
      } else {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) await esp32.swipe(x1, y1, x2, y2, durationMs);
        else if (this.bleReadyFor(device.id)) await this.bleHid.swipe(x1, y1, x2, y2, durationMs);
        else await this.ios.swipe(device.serial, start.x, start.y, end.x, end.y, durationMs);
      }
    } catch (error) {
      this.log('error', 'Swipe failed', messageOf(error));
      this.toast('error', 'Swipe failed', messageOf(error));
    }
  }

  async press(key: KeyAction): Promise<void> {
    const device = this.activeDevice;
    if (!device) return;
    if (device.isDemo) {
      const demo = this.activeDemo;
      if (demo?.press(key)) this.sendDemoFrame(true);
      return;
    }
    if (device.platform === 'ios') {
      const size = this.inputSize(device);
      try {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.press(key);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.press(key);
          return;
        }
        if (key === 'home') {
          // Modern iPhones expose Home as an upward swipe from the bottom edge.
          await this.ios.swipe(
            device.serial,
            size.width / 2,
            size.height * 0.985,
            size.width / 2,
            size.height * 0.58,
            220,
          );
        } else if (key === 'back') {
          // There is no hardware Back; the system gesture is a left-edge swipe.
          await this.ios.swipe(
            device.serial,
            Math.max(2, size.width * 0.015),
            size.height / 2,
            size.width * 0.42,
            size.height / 2,
            200,
          );
        } else {
          this.toast('info', 'Not available on iPhone', 'iOS does not expose hardware buttons to this bridge.');
        }
      } catch (error) {
        this.toast('error', 'iPhone gesture failed', messageOf(error));
      }
      return;
    }
    try {
      await this.adb.key(device.serial, KEYCODES[key]);
    } catch (error) {
      this.toast('error', 'Key press failed', messageOf(error));
    }
  }

  async typeText(text: string): Promise<void> {
    const device = this.activeDevice;
    if (!device) return;
    if (device.isDemo) {
      this.toast('info', 'Keyboard input is visual only in the demo');
      return;
    }
    if (device.platform === 'ios') {
      try {
        const esp32 = this.esp32ForDevice(device);
        if (esp32) {
          await esp32.typeText(text);
          return;
        }
        if (this.bleReadyFor(device.id)) {
          await this.bleHid.typeText(text);
          return;
        }
        this.toast(
          'info',
          'Connect ESP32-S3 or BLE HID for iPhone typing',
          'Enable macOS BLE HID or pair an ESP32-S3 board in Connect.',
        );
      } catch (error) {
        this.toast('error', 'iPhone typing failed', messageOf(error));
      }
      return;
    }
    // eslint-disable-next-line no-control-regex -- ASCII-only guard for adb input
    if (/[^\x00-\x7F]/.test(text)) {
      this.toast('info', 'ASCII only over adb', 'Android’s input command cannot type non-ASCII characters.');
    }
    try {
      await this.adb.typeText(device.serial, text);
    } catch (error) {
      this.toast('error', 'Typing failed', messageOf(error));
    }
  }

  // -------------------------------------------------------------------------
  // Store and apps
  // -------------------------------------------------------------------------

  async openStore(appId?: string): Promise<void> {
    const device = this.activeDevice;
    if (!device) {
      this.toast('error', 'No device selected');
      return;
    }
    const target = device.platform;
    if (device.isDemo) {
      const demo = this.activeDemo;
      if (appId && demo) demo.openDetail(appId);
      else demo?.openStore();
      this.sendDemoFrame(true);
      this.log('info', appId ? `Opened ${CATALOG_BY_ID[appId]?.name ?? 'app'} in the demo store` : 'Opened the demo store');
      return;
    }
    const link = storeLink({ platform: target, appId });
    try {
      await this.openUrlOnDevice(device, link.deep, link.web);
      if (appId) {
        const app = CATALOG_BY_ID[appId];
        this.log('info', `Opened ${app.name} on the ${target === 'ios' ? 'App Store' : 'Play Store'}`, link.web);
      } else {
        this.log('info', `Opened the ${target === 'ios' ? 'App Store' : 'Play Store'} on ${device.name}`);
      }
    } catch (error) {
      this.log('warn', 'Could not open the store directly', messageOf(error));
      await this.showQr(appId ?? '');
    }
  }

  async searchStore(query: string): Promise<void> {
    const trimmed = query.trim();
    const device = this.activeDevice;
    if (!device) return;
    if (device.isDemo) {
      const demo = this.activeDemo;
      demo?.search(trimmed);
      this.sendDemoFrame(true);
      this.log('info', `Searched the demo store for “${trimmed}”`);
      return;
    }
    const link = storeLink({ platform: device.platform, query: trimmed });
    try {
      await this.openUrlOnDevice(device, link.deep, link.web);
      this.log('info', `Searching the ${device.platform === 'ios' ? 'App Store' : 'Play Store'} for “${trimmed}”`);
    } catch (error) {
      this.log('warn', 'Store search failed', messageOf(error));
      await this.showQr('');
    }
  }

  private async openUrlOnDevice(device: DeviceInfo, deep: string, web: string): Promise<void> {
    if (device.platform === 'android') {
      try {
        await this.adb.openUrl(device.serial, deep);
      } catch {
        await this.adb.openUrl(device.serial, web);
      }
      return;
    }
    if (!this.ios.canOpenUrl) {
      throw new Error('idb is required to open a URL on iPhone.');
    }
    try {
      await this.ios.openUrl(device.serial, deep);
    } catch {
      await this.ios.openUrl(device.serial, web);
    }
  }

  async installApp(appId: string): Promise<void> {
    const app = CATALOG_BY_ID[appId];
    const device = this.activeDevice;
    if (!app || !device) return;

    if (device.isDemo) {
      const demo = this.activeDemo;
      if (!demo) return;
      if (demo.isInstalled(appId)) {
        demo.openApp(appId);
        this.sendDemoFrame(true);
        return;
      }
      if (demo.startInstall(appId)) {
        this.emitInstall({ appId, phase: 'downloading', progress: 0.02, message: 'Starting demo download' });
        this.log('info', `${app.name} · downloading on the demo phone`, `${app.size} · demo store`);
        this.sendDemoFrame(true);
      }
      return;
    }

    if (!device.capabilities.store) {
      await this.showQr(appId);
      this.log('warn', `Can’t open the App Store automatically`, device.hint ?? undefined);
      return;
    }

    this.pendingInstall = { deviceId: device.id, appId, startedAt: Date.now() };
    this.emitInstall({
      appId,
      phase: 'queued',
      progress: 0.1,
      message: 'Finish the install on your phone',
    });
    this.log('info', `Opened ${app.name} in the ${device.platform === 'ios' ? 'App Store' : 'Play Store'}`, 'Waiting for the install to complete on the phone.');
    this.startInstallWatch();
    await this.openStore(appId);
  }

  private startInstallWatch(): void {
    if (this.installWatch) clearInterval(this.installWatch);
    this.installWatch = setInterval(() => void this.checkPendingInstall(true), 1600);
  }

  private async checkPendingInstall(active = false): Promise<void> {
    const pending = this.pendingInstall;
    if (!pending) return;
    const device = this.activeDevice;
    if (!device || device.id !== pending.deviceId) {
      this.pendingInstall = null;
      if (this.installWatch) clearInterval(this.installWatch);
      this.installWatch = null;
      return;
    }
    if (!device.isDemo && !active) {
      // The periodic installed list already refreshed; inspect it first.
      const app = CATALOG_BY_ID[pending.appId];
      const hit = this.installed.find(
        (item) =>
          item.appId === pending.appId ||
          item.packageId === app.androidPackage ||
          item.packageId === app.iosBundleId,
      );
      if (hit) {
        this.finishInstall(app, device);
        return;
      }
    }
    if (active) {
      try {
        let found = false;
        const app = CATALOG_BY_ID[pending.appId];
        if (device.platform === 'android') {
          const { all } = await this.adb.installedPackages(device.serial);
          found = all.has(app.androidPackage);
        } else {
          const apps = await this.ios.installedApps(device.serial);
          found = apps.some((item) => item.bundleId === app.iosBundleId);
        }
        if (found) {
          this.finishInstall(app, device);
          return;
        }
      } catch {
        // The store may still be foregrounded; retry next tick.
      }
    }
    if (Date.now() - pending.startedAt > 300_000) {
      this.pendingInstall = null;
      if (this.installWatch) clearInterval(this.installWatch);
      this.installWatch = null;
      this.emitInstall({
        appId: pending.appId,
        phase: 'failed',
        progress: 0,
        message: 'Timed out waiting for the install',
      });
      this.log('warn', `${CATALOG_BY_ID[pending.appId].name} was not installed`, 'Finish the download in the store, then refresh.');
    }
  }

  private finishInstall(app: CatalogApp, device: DeviceInfo): void {
    this.pendingInstall = null;
    if (this.installWatch) clearInterval(this.installWatch);
    this.installWatch = null;
    this.emitInstall({ appId: app.id, phase: 'done', progress: 1, message: `Installed on ${device.name}` });
    this.log('success', `${app.name} installed on ${device.name}`);
    this.toast('success', `${app.name} is installed`, 'Open it from the Installed tab or the phone screen.');
    void this.refreshInstalled();
  }

  async openApp(packageId: string): Promise<void> {
    const device = this.activeDevice;
    if (!device) return;
    const catalog =
      CATALOG.find((app) => app.id === packageId) ?? findAppByPackage(packageId);
    const target =
      catalog && device.platform === 'ios' ? catalog.iosBundleId : (catalog?.androidPackage ?? packageId);
    try {
      if (device.isDemo) {
        const demo = this.activeDemo;
        if (!demo) return;
        const opened = catalog ? demo.openApp(catalog.id) : demo.openPackage(packageId);
        if (!opened) {
          this.toast('info', 'Not installed yet', 'Install it from the store first.');
          return;
        }
        this.sendDemoFrame(true);
        this.log('success', `${catalog?.name ?? packageId} opened`, 'Demo device');
        return;
      }
      if (device.platform === 'android') {
        await this.adb.launch(device.serial, target);
      } else {
        await this.ios.launch(device.serial, target);
      }
      this.log('success', `${catalog?.name ?? packageId} launched`, device.name);
    } catch (error) {
      this.toast('error', 'Could not launch app', messageOf(error));
      this.log('error', `Launch failed for ${catalog?.name ?? packageId}`, messageOf(error));
    }
  }

  async installFromFile(): Promise<void> {
    const device = this.activeDevice;
    const window = this.options.getWindow();
    if (!device) return;
    if (device.isDemo) {
      this.toast('info', 'Demo devices don’t accept files', 'Connect a real phone to sideload.');
      return;
    }
    const filters =
      device.platform === 'android'
        ? [{ name: 'Android package', extensions: ['apk'] }]
        : [{ name: 'iOS app', extensions: ['ipa'] }];
    const options = {
      title: device.platform === 'android' ? 'Install an APK' : 'Install an IPA',
      properties: ['openFile' as const],
      filters,
    };
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return;
    const file = result.filePaths[0];
    this.log('info', `Installing ${file.split('/').pop()}`, device.name);
    try {
      if (device.platform === 'android') {
        const message = await this.adb.install(device.serial, file);
        this.log('success', 'APK installed', message);
      } else {
        const message = await this.ios.install(device.serial, file);
        this.log('success', 'IPA installed', message);
      }
      this.toast('success', 'App installed', 'The Installed tab has been refreshed.');
      await this.refreshInstalled();
    } catch (error) {
      this.toast('error', 'Install failed', messageOf(error));
      this.log('error', 'Install failed', messageOf(error));
    }
  }

  // -------------------------------------------------------------------------
  // QR, Wi-Fi, misc
  // -------------------------------------------------------------------------

  async showQr(appId: string): Promise<void> {
    const device = this.activeDevice;
    const platform = device?.platform ?? 'android';
    const app = appId ? CATALOG_BY_ID[appId] : null;
    const link = storeLink({ platform, appId: app?.id });
    const url = app ? link.web : platform === 'ios' ? 'https://apps.apple.com' : 'https://play.google.com/store/apps';
    const dataUrl = await QRCode.toDataURL(url, {
      margin: 1,
      width: 420,
      color: { dark: '#0b0c0f', light: '#ffffff' },
    });
    this.qr = {
      appId: app?.id ?? '',
      title: app ? `Get ${app.name}` : 'Open the store',
      subtitle: `Scan with your ${platform === 'ios' ? 'iPhone' : 'Android'} camera`,
      dataUrl,
      url,
    };
    this.emitState();
  }

  async hideQr(): Promise<void> {
    this.qr = null;
    this.emitState();
  }

  async connectWifi(address: string): Promise<AppState> {
    const target = address.trim();
    if (!target) return this.getState();
    if (!this.adb.path) {
      this.toast('error', 'adb not found', 'Install Android platform-tools first.');
      return this.getState();
    }
    try {
      const message = await this.adb.connect(target);
      this.log('success', 'Wi-Fi connection requested', message);
      await new Promise((resolve) => setTimeout(resolve, 800));
      await this.refreshDevices();
      this.toast('success', 'Connected', 'Checking for the device…');
    } catch (error) {
      this.toast('error', 'Wi-Fi connection failed', messageOf(error));
      this.log('error', 'Wi-Fi connection failed', messageOf(error));
    }
    return this.getState();
  }

  async openExternal(url: string): Promise<void> {
    if (!/^https?:\/\//.test(url)) return;
    await shell.openExternal(url);
  }

  async clearActivity(): Promise<void> {
    this.activity = [];
    this.emitState();
  }

  getCatalogCategories(): string[] {
    return APP_CATEGORIES;
  }

  /** Used by the screenshot harness and for late-joining renderers. */
  replayLastFrame(): void {
    // Frames are intentionally not cached; the engine sends a fresh one within
    // one interval of a renderer subscribing.
  }

  async openDataFolder(): Promise<void> {
    await shell.openPath(this.options.dataDir);
  }

  getDataPath(): string {
    return app.getPath('userData');
  }

  hasTool(id: string): boolean {
    return this.tools.find((tool) => tool.id === id)?.found ?? false;
  }

}

function messageOf(error: unknown): string {
  if (error instanceof AdbError) return error.message || 'adb error';
  return error instanceof Error ? error.message : String(error);
}

function isStoredModel(value: unknown): value is PhoneModel {
  if (!value || typeof value !== 'object') return false;
  const model = value as Partial<PhoneModel>;
  const screen = model.screen as { width?: unknown; height?: unknown } | undefined;
  return (
    typeof model.id === 'string' &&
    model.id.startsWith('custom-') &&
    (model.platform === 'android' || model.platform === 'ios') &&
    typeof model.name === 'string' &&
    model.name.trim().length > 0 &&
    typeof model.manufacturer === 'string' &&
    typeof model.osVersion === 'string' &&
    typeof model.frameColor === 'string' &&
    /^#[0-9a-f]{6}$/i.test(model.frameColor) &&
    typeof model.displayInches === 'number' &&
    model.displayInches > 2 &&
    model.displayInches < 15 &&
    Boolean(screen) &&
    Number.isFinite(Number(screen?.width)) &&
    Number.isFinite(Number(screen?.height)) &&
    Number(screen?.width) >= 200 &&
    Number(screen?.width) <= 6000 &&
    Number(screen?.height) >= 200 &&
    Number(screen?.height) <= 6000
  );
}

function normalizeNewModel(input: NewPhoneModel): NewPhoneModel {
  const platform: PhonePlatform = input.platform === 'ios' ? 'ios' : 'android';
  const name = String(input.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 48);
  const manufacturer = String(input.manufacturer ?? '').trim().slice(0, 32);
  const osVersion = String(input.osVersion ?? '').trim().slice(0, 20);
  const width = Math.round(Number(input.screen?.width));
  const height = Math.round(Number(input.screen?.height));
  const displayInches = Number(input.displayInches);
  const frameColor = /^#[0-9a-f]{6}$/i.test(String(input.frameColor))
    ? String(input.frameColor)
    : '#8b8f96';
  if (!name) throw new Error('Give the phone model a name.');
  if (!Number.isFinite(width) || width < 320 || width > 5000) {
    throw new Error('Screen width must be between 320 and 5000 pixels.');
  }
  if (!Number.isFinite(height) || height < 480 || height > 5000) {
    throw new Error('Screen height must be between 480 and 5000 pixels.');
  }
  if (!Number.isFinite(displayInches) || displayInches < 3 || displayInches > 12) {
    throw new Error('Screen size must be between 3 and 12 inches.');
  }
  return {
    platform,
    name,
    manufacturer: manufacturer || (platform === 'ios' ? 'Apple' : 'Custom'),
    osVersion: osVersion || (platform === 'ios' ? '26' : '16'),
    screen: { width, height },
    displayInches: Math.round(displayInches * 100) / 100,
    frameColor,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function cleanModel(model: string): string {
  return model.replace(/_/g, ' ').replace(/\s+/g, ' ').trim() || 'Android device';
}
