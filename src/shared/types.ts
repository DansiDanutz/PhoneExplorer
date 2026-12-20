import type { MirrorEvent, MirrorInput, MirrorMode } from './mirror-keys';
/**
 * Types shared between the Electron main process, the preload bridge and the
 * React renderer. Keep this module free of Node and DOM imports.
 */

export type PhonePlatform = 'android' | 'ios';
export type DeviceConnection = 'usb' | 'wifi' | 'virtual';
export type DeviceStatus = 'online' | 'unauthorized' | 'offline' | 'connecting' | 'error';

/** How input is injected into the active phone. */
export type ControlEngine = 'scrcpy' | 'uhid' | 'adb' | 'idb' | 'esp32' | 'ble-hid' | 'demo';
export type SafetyMode = 'ask' | 'auto' | 'always';
export type VisionProvider = 'ollama' | 'openai-compatible' | 'manina-locate';

export interface Esp32DeviceConfig {
  id: string;
  name: string;
  host: string;
  videoPort: number;
  controlPort: number;
  pointerMode: 'abs' | 'relative';
  resolution?: { width: number; height: number };
}

export interface MirrorCaptureResponse {
  requestId: string;
  dataUrl: string | null;
  width: number;
  height: number;
  error?: string;
}

export interface BleHidStatus {
  supported: boolean;
  helperFound: boolean;
  helperPath: string | null;
  running: boolean;
  advertising: boolean;
  radioState: string;
  subscribers: number;
  centralId?: string | null;
  boundDeviceId?: string | null;
  error?: string;
}

export interface AirPlayStatus {
  available: boolean;
  binaryPath: string | null;
  running: boolean;
  receiverName: string;
  hint?: string;
}

export interface RemoteBridgeStatus {
  tailscaleInstalled: boolean;
  tailscaleConnected: boolean;
  dnsName: string | null;
  enabled: boolean;
  httpsPort: number;
  url: string | null;
  mcpUrl: string | null;
  token: string | null;
  expiresAt: number | null;
  error?: string;
}

export type Capability =
  | 'mirror'
  | 'input'
  | 'store'
  | 'launch'
  | 'installFile'
  | 'installedApps';

export interface DeviceCapabilities {
  mirror: boolean;
  liveVideo?: boolean;
  input: boolean;
  store: boolean;
  launch: boolean;
  installFile: boolean;
  installedApps: boolean;
}

export interface DeviceInfo {
  id: string;
  name: string;
  model: string;
  platform: PhonePlatform;
  osVersion: string;
  connection: DeviceConnection;
  status: DeviceStatus;
  serial: string;
  resolution: { width: number; height: number } | null;
  battery: number | null;
  isDemo: boolean;
  /** Present on demo devices: the selected hardware profile. */
  modelId?: string;
  frameColor?: string;
  displayInches?: number;
  controlEngine?: ControlEngine;
  capabilities: DeviceCapabilities;
  /** Short, user-facing explanation when something is degraded. */
  hint: string | null;
}

export type MarkName =
  | 'music'
  | 'camera'
  | 'chat'
  | 'plane'
  | 'play'
  | 'pin'
  | 'film'
  | 'owl'
  | 'game'
  | 'note'
  | 'home'
  | 'car'
  | 'mail'
  | 'hash'
  | 'x'
  | 'grid'
  | 'gear'
  | 'clock'
  | 'cloud'
  | 'phone'
  | 'compass'
  | 'calendar';

export type DemoScene =
  | 'music'
  | 'social'
  | 'chat'
  | 'video'
  | 'maps'
  | 'learning'
  | 'notes'
  | 'travel'
  | 'mail'
  | 'workspace'
  | 'ride'
  | 'poker';

export interface CatalogApp {
  id: string;
  name: string;
  publisher: string;
  category: string;
  tagline: string;
  description: string;
  color: string;
  ink: string;
  mark: MarkName;
  androidPackage: string;
  iosAppId: string;
  iosBundleId: string;
  rating: number;
  installs: string;
  size: string;
  scene: DemoScene;
  /** Prefer a store search for region-restricted listings. */
  storeQuery?: string;
}

export interface InstalledApp {
  appId: string | null;
  name: string;
  packageId: string;
  version: string | null;
  system: boolean;
}

export type ActivityLevel = 'info' | 'success' | 'warn' | 'error' | 'device';

export interface ActivityItem {
  id: string;
  ts: number;
  level: ActivityLevel;
  message: string;
  detail?: string;
}

export interface PreviewState {
  active: boolean;
  fps: number;
  paused: boolean;
  seq: number;
  lastFrameAt: number | null;
  width: number | null;
  height: number | null;
}

export interface ToolStatus {
  id: string;
  label: string;
  found: boolean;
  path: string | null;
  hint: string | null;
  url: string | null;
}

export type InstallPhase = 'queued' | 'downloading' | 'installing' | 'done' | 'failed';

export interface InstallProgress {
  appId: string;
  phase: InstallPhase;
  progress: number;
  message: string;
}

export interface PhoneScreen {
  width: number;
  height: number;
}

/** A demo hardware profile, either built in or created by the user. */
export interface PhoneModel {
  id: string;
  platform: PhonePlatform;
  name: string;
  manufacturer: string;
  osVersion: string;
  screen: PhoneScreen;
  displayInches: number;
  frameColor: string;
  year: number;
  builtin: boolean;
}

export type NewPhoneModel = Omit<PhoneModel, 'id' | 'builtin' | 'year'>;

export interface Settings {
  fps: number;
  quality: number;
  autoPreview: boolean;
  adbPath: string;
  demoPlatform: PhonePlatform;
  reduceMotion: boolean;
  invertScroll: boolean;
  /** 0 keeps every Library item; otherwise screenshots/recordings older than N days are deleted. */
  libraryRetentionDays: number;
  customModels: PhoneModel[];
  defaultAndroidModelId: string;
  defaultIosModelId: string;
  androidInputMode: 'uhid' | 'inject';
  safetyMode: SafetyMode;
  visionProvider: VisionProvider;
  visionApiUrl: string;
  esp32Devices: Esp32DeviceConfig[];
  airplayReceiverPath: string;
}

export interface AppState {
  devices: DeviceInfo[];
  activeDeviceId: string | null;
  installed: InstalledApp[];
  catalog: CatalogApp[];
  models: PhoneModel[];
  defaultModels: { android: string; ios: string };
  activity: ActivityItem[];
  preview: PreviewState;
  installs: Record<string, InstallProgress>;
  tools: ToolStatus[];
  settings: Settings;
  version: string;
  platform: string;
  qr: QrPayload | null;
}

export type KeyAction =
  | 'home'
  | 'back'
  | 'recents'
  | 'power'
  | 'wake'
  | 'volume_up'
  | 'volume_down';

export interface ScreenshotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenshotRequest {
  rect?: ScreenshotRect;
  dataUrl?: string;
  /** Capture the whole app window instead of the phone stage. */
  fullWindow?: boolean;
  /** Human label shown in the Library and Artefacts document. */
  label?: string;
  /** One-line explanation of what this screen shows. */
  caption?: string;
  /** Group related captures, e.g. a walkthrough. */
  group?: string;
  /** Do not emit a toast for each capture in a batch. */
  quiet?: boolean;
}

export interface Screenshot {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  width: number;
  height: number;
  deviceName: string;
  platform: PhonePlatform | null;
  thumbnail: string;
  caption?: string;
  group?: string;
}

export interface ScreenshotListOptions {
  /** Number of newest entries to skip (default 0). */
  offset?: number;
  /** Page size, 1–400 (default 120). */
  limit?: number;
}

export interface OcrBox {
  text: string;
  confidence: number;
  /** Normalized top-left coordinates and size. */
  x: number;
  y: number;
  width: number;
  height: number;
  center: { x: number; y: number };
}

export interface PhoneUiNode {
  id: string;
  label: string;
  role: string;
  packageName: string;
  bounds: { x: number; y: number; width: number; height: number };
  /** Center in normalized phone coordinates (0..1). */
  center: { x: number; y: number };
  clickable: boolean;
  enabled: boolean;
  selected: boolean;
  scrollable: boolean;
}

export interface RecordingStart {
  startedAt: number;
  videoPath: string;
}

export interface RecordingResult extends RecordingStart {
  stoppedAt: number;
  screenshots: Screenshot[];
}

export interface LayaCandidate {
  id: string;
  label: string;
  description: string;
}

export interface LayaChoice {
  id: string;
  confidence: number;
  model?: string;
}

export interface ArtefactSection {
  id: string;
  title: string;
  description: string;
  image: string;
}

export interface ArtefactInput {
  title: string;
  subtitle: string;
  deviceName: string;
  sections: ArtefactSection[];
  /** Suppress the completion toast during a batch capture. */
  quiet?: boolean;
}

export interface ArtefactDocument extends ArtefactInput {
  version: 1;
  createdAt: number;
  folder: string;
}

export interface FramePayload {
  deviceId: string;
  mime: string;
  data: string;
  width: number;
  height: number;
  seq: number;
  /** Hotspots are only emitted by the built-in demo device. */
  hotspots?: Hotspot[];
}

export interface Hotspot {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  action?: string;
  value?: string;
}

export type ServerEvent =
  | { type: 'state'; state: AppState }
  | { type: 'frame'; frame: FramePayload }
  | { type: 'activity'; item: ActivityItem }
  | { type: 'install'; progress: InstallProgress }
  | { type: 'toast'; tone: 'success' | 'error' | 'info'; title: string; body?: string }
  | { type: 'preview'; active: boolean; reason?: string };

export interface PhoneAPI {
  mirrorStart(mode: MirrorMode): Promise<{ mode: MirrorMode }>;
  mirrorStop(): Promise<void>;
  mirrorInput(input: MirrorInput): void;
  onMirror(listener: (event: MirrorEvent) => void): () => void;
  onMirrorCaptureRequest(listener: (requestId: string) => void): () => void;
  sendMirrorCaptureResponse(payload: MirrorCaptureResponse): void;
  addEsp32Device(config: Omit<Esp32DeviceConfig, 'id'> & { id?: string }): Promise<AppState>;
  removeEsp32Device(id: string): Promise<AppState>;
  bleHidStatus(): Promise<BleHidStatus>;
  bindBleHid(deviceId: string, central: string): Promise<BleHidStatus>;
  bleHidStart(deviceName?: string): Promise<BleHidStatus>;
  bleHidStop(): Promise<BleHidStatus>;
  airplayStatus(): Promise<AirPlayStatus>;
  remoteStatus(): Promise<RemoteBridgeStatus>;
  remoteEnable(options?: { httpsPort?: number; ttlHours?: number }): Promise<RemoteBridgeStatus>;
  remoteDisable(): Promise<RemoteBridgeStatus>;
  remoteRotateToken(): Promise<RemoteBridgeStatus>;
  webModels(): Promise<string[]>;
  openWebPreview(url: string, model: string): Promise<void>;
  getState(): Promise<AppState>;
  refresh(): Promise<AppState>;
  selectDevice(deviceId: string): Promise<AppState>;
  useDemo(platform: PhonePlatform | null): Promise<AppState>;
  selectDemoModel(platform: PhonePlatform, modelId: string): Promise<AppState>;
  setDefaultModel(platform: PhonePlatform, modelId: string): Promise<AppState>;
  addPhoneModel(input: NewPhoneModel): Promise<AppState>;
  deletePhoneModel(modelId: string): Promise<AppState>;
  startPreview(): Promise<AppState>;
  stopPreview(): Promise<AppState>;
  tap(x: number, y: number): Promise<void>;
  longPress(x: number, y: number, durationMs?: number): Promise<void>;
  swipe(x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<void>;
  scroll(x: number, y: number, deltaX: number, deltaY: number): Promise<void>;
  pinch(x: number, y: number, scale: number): Promise<void>;
  press(key: KeyAction): Promise<void>;
  captureScreenshot(request: ScreenshotRequest): Promise<Screenshot>;
  chooseWithLaya(
    state: Record<string, unknown>,
    candidates: LayaCandidate[],
  ): Promise<LayaChoice>;
  dumpAndroidUi(): Promise<PhoneUiNode[]>;
  capturePhoneScreen(request: ScreenshotRequest): Promise<Screenshot>;
  ocrScreenshot(id: string): Promise<OcrBox[]>;
  restartAndroidApp(packageName: string): Promise<void>;
  startPhoneRecording(): Promise<RecordingStart>;
  stopPhoneRecording(): Promise<RecordingResult>;
  saveArtefact(input: ArtefactInput): Promise<ArtefactDocument>;
  getArtefact(): Promise<ArtefactDocument | null>;
  openArtefact(): Promise<void>;
  revealArtefact(): Promise<void>;
  listScreenshots(options?: ScreenshotListOptions): Promise<Screenshot[]>;
  getScreenshotsFolder(): Promise<string>;
  loadScreenshot(id: string): Promise<string>;
  deleteScreenshot(id: string): Promise<void>;
  revealScreenshot(id: string): Promise<void>;
  revealScreenshotsFolder(): Promise<void>;
  typeText(text: string): Promise<void>;
  openStore(appId?: string): Promise<void>;
  searchStore(query: string): Promise<void>;
  installApp(appId: string): Promise<void>;
  openApp(packageId: string): Promise<void>;
  installFromFile(): Promise<void>;
  showQr(appId: string): Promise<void>;
  hideQr(): Promise<void>;
  openExternal(url: string): Promise<void>;
  connectWifi(address: string): Promise<AppState>;
  updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): Promise<AppState>;
  clearActivity(): Promise<void>;
  subscribe(listener: (event: ServerEvent) => void): () => void;
  onNavigate(listener: (view: string) => void): () => void;
  getUpdateStatus(): Promise<UpdateStatus | null>;
  openUpdate(): Promise<void>;
  onUpdate(listener: (status: UpdateStatus) => void): () => void;
}

export interface UpdateStatus {
  current: string;
  latest: string;
  available: boolean;
  url: string;
  checkedAt: number;
  /** True when GitHub couldn't be reached and this is the last cached answer. */
  stale: boolean;
}

export interface QrPayload {
  appId: string;
  title: string;
  subtitle: string;
  dataUrl: string;
  url: string;
}

export type ArtemisProfile = 'flash' | 'pro';
export type ArtemisVerificationLevel = 'off' | 'final' | 'checkpoints' | 'strict';
export type ArtemisExplorerMode = 'flash' | 'pro' | 'ultra';

export interface ArtemisHelperStatus {
  installed: boolean;
  enabled: boolean;
  reachable: boolean;
  versionCode: number | null;
  protocolVersion: number | null;
  localPort: number | null;
}

export interface ArtemisActiveTask {
  deviceId: string | null;
  sessionId: string | null;
  goal: string | null;
  pid: number | null;
  ingress: string | null;
}

export interface ArtemisDaemonStatus {
  installed: boolean;
  repoDir: string;
  baseUrl: string;
  reachable: boolean;
  ownedByPhoneExplorer: boolean;
  status: string;
  running: boolean;
  goal: string | null;
  sessionId: string | null;
  profile: ArtemisProfile | null;
  activeTasks: ArtemisActiveTask[];
  configuredProviders: string[];
  helper: ArtemisHelperStatus | null;
  error?: string;
}

export interface ArtemisRunRequest {
  goal: string;
  profile?: ArtemisProfile;
  verificationLevel?: ArtemisVerificationLevel;
  explorerMode?: ArtemisExplorerMode;
}

export interface ArtemisRunResponse {
  ok: boolean;
  status: string;
  sessionId: string | null;
  goal: string;
  profile: ArtemisProfile;
  deviceSerial: string;
  error?: string;
}

export interface ArtemisTaskStep {
  index: number;
  label: string;
  detail?: string;
  status?: string;
  timestamp?: number;
}

export interface ArtemisSessionSummary {
  ok: boolean;
  sessionId: string;
  status: string;
  goal: string | null;
  profile: ArtemisProfile | null;
  deviceSerial: string | null;
  stepCount: number;
  steps: ArtemisTaskStep[];
  finalResponse?: string | null;
  error?: string | null;
}

export interface LocalVisionStatus {
  available: boolean;
  endpoint: string;
  provider?: VisionProvider;
  model: string | null;
  installedModels: string[];
  keepAliveSeconds: number;
  error?: string;
}

export interface VisionGroundRequest {
  goal: string;
  execute?: boolean;
  minConfidence?: number;
  allowDestructive?: boolean;
  confirmMoney?: boolean;
  safetyMode?: SafetyMode;
  provider?: VisionProvider;
  apiUrl?: string;
  apiKey?: string;
  model?: string;
  includeImage?: boolean;
  deviceId?: string;
}

export interface VisionGroundResult {
  ok: boolean;
  goal: string;
  model: string;
  found: boolean;
  label: string;
  reason: string;
  confidence: number;
  destructive: boolean;
  blockedBySafety: boolean;
  safetyMode?: SafetyMode;
  safetyCategory?: string;
  blockedReason?: string;
  executed: boolean;
  pixel: { x: number; y: number } | null;
  normalized: { x: number; y: number } | null;
  bounds: { x: number; y: number; width: number; height: number } | null;
  device: { serial: string; name: string; width: number; height: number };
  timings: { screenshotMs: number; modelMs: number; totalMs: number };
  preview?: string;
  hint?: string;
  error?: string;
}
