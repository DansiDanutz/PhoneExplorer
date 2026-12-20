import { contextBridge, ipcRenderer } from 'electron';
import type {
  ArtefactInput,
  Esp32DeviceConfig,
  KeyAction,
  LayaCandidate,
  MirrorCaptureResponse,
  NewPhoneModel,
  PhoneAPI,
  PhonePlatform,
  ScreenshotListOptions,
  ScreenshotRequest,
  ServerEvent,
  Settings,
  UpdateStatus,
} from '../shared/types';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>;

const api: PhoneAPI = {
  mirrorStart: (mode) => invoke('phone:mirror:start', mode),
  mirrorStop: () => invoke('phone:mirror:stop'),
  // Fire-and-forget: a mouse drag must not wait for a round trip per event.
  mirrorInput: (input) => ipcRenderer.send('phone:mirror:input', input),
  onMirror: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]): void => {
      listener(payload);
    };
    ipcRenderer.on('phone:mirror', wrapped);
    return () => ipcRenderer.removeListener('phone:mirror', wrapped);
  },
  onMirrorCaptureRequest: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, requestId: string): void => {
      listener(requestId);
    };
    ipcRenderer.on('phone:mirror:capture-req', wrapped);
    return () => ipcRenderer.removeListener('phone:mirror:capture-req', wrapped);
  },
  sendMirrorCaptureResponse: (payload: MirrorCaptureResponse) =>
    ipcRenderer.send('phone:mirror:capture-res', payload),
  addEsp32Device: (config: Omit<Esp32DeviceConfig, 'id'> & { id?: string }) =>
    invoke('phone:esp32:add', config),
  removeEsp32Device: (id: string) => invoke('phone:esp32:remove', id),
  bindBleHid: (deviceId: string, central: string) => invoke('phone:blehid:bind', deviceId, central),
  bleHidStatus: () => invoke('phone:blehid:status'),
  bleHidStart: (deviceName?: string) => invoke('phone:blehid:start', deviceName),
  bleHidStop: () => invoke('phone:blehid:stop'),
  airplayStatus: () => invoke('phone:airplay:status'),
  remoteStatus: () => invoke('phone:remote:status'),
  remoteEnable: (options?: { httpsPort?: number; ttlHours?: number }) =>
    invoke('phone:remote:enable', options),
  remoteDisable: () => invoke('phone:remote:disable'),
  remoteRotateToken: () => invoke('phone:remote:rotate'),
  webModels: () => invoke('phone:web-models'),
  openWebPreview: (url, model) => invoke('phone:web-preview', url, model),
  getState: () => invoke('phone:state'),
  refresh: () => invoke('phone:refresh'),
  selectDevice: (deviceId: string) => invoke('phone:select', deviceId),
  useDemo: (platform: PhonePlatform | null) => invoke('phone:demo', platform),
  selectDemoModel: (platform: PhonePlatform, modelId: string) =>
    invoke('phone:model:select', platform, modelId),
  setDefaultModel: (platform: PhonePlatform, modelId: string) =>
    invoke('phone:model:default', platform, modelId),
  addPhoneModel: (input: NewPhoneModel) => invoke('phone:model:add', input),
  deletePhoneModel: (modelId: string) => invoke('phone:model:delete', modelId),
  startPreview: () => invoke('phone:preview:start'),
  stopPreview: () => invoke('phone:preview:stop'),
  tap: (x: number, y: number) => invoke('phone:tap', x, y),
  longPress: (x: number, y: number, durationMs?: number) =>
    invoke('phone:longpress', x, y, durationMs),
  swipe: (x1: number, y1: number, x2: number, y2: number, durationMs?: number) =>
    invoke('phone:swipe', x1, y1, x2, y2, durationMs),
  scroll: (x: number, y: number, deltaX: number, deltaY: number) =>
    invoke('phone:scroll', x, y, deltaX, deltaY),
  pinch: (x: number, y: number, scale: number) => invoke('phone:pinch', x, y, scale),
  press: (key: KeyAction) => invoke('phone:press', key),
  typeText: (text: string) => invoke('phone:type', text),
  captureScreenshot: (request: ScreenshotRequest) => invoke('phone:screenshot:capture', request),
  chooseWithLaya: (state: Record<string, unknown>, candidates: LayaCandidate[]) =>
    invoke('phone:laya:choose', state, candidates),
  dumpAndroidUi: () => invoke('phone:ui:dump'),
  capturePhoneScreen: (request: ScreenshotRequest) => invoke('phone:ui:capture', request),
  ocrScreenshot: (id: string) => invoke('phone:ui:ocr', id),
  restartAndroidApp: (packageName: string) => invoke('phone:ui:restart', packageName),
  startPhoneRecording: () => invoke('phone:record:start'),
  stopPhoneRecording: () => invoke('phone:record:stop'),
  saveArtefact: (input: ArtefactInput) => invoke('phone:artefact:save', input),
  getArtefact: () => invoke('phone:artefact:get'),
  openArtefact: () => invoke('phone:artefact:open'),
  revealArtefact: () => invoke('phone:artefact:reveal'),
  listScreenshots: (options?: ScreenshotListOptions) => invoke('phone:screenshot:list', options),
  getScreenshotsFolder: () => invoke('phone:screenshot:folder-path'),
  loadScreenshot: (id: string) => invoke('phone:screenshot:load', id),
  deleteScreenshot: (id: string) => invoke('phone:screenshot:delete', id),
  revealScreenshot: (id: string) => invoke('phone:screenshot:reveal', id),
  revealScreenshotsFolder: () => invoke('phone:screenshot:folder'),
  openStore: (appId?: string) => invoke('phone:store:open', appId),
  searchStore: (query: string) => invoke('phone:store:search', query),
  installApp: (appId: string) => invoke('phone:app:install', appId),
  openApp: (packageId: string) => invoke('phone:app:open', packageId),
  installFromFile: () => invoke('phone:app:install-file'),
  showQr: (appId: string) => invoke('phone:qr:show', appId),
  hideQr: () => invoke('phone:qr:hide'),
  openExternal: (url: string) => invoke('phone:external', url),
  connectWifi: (address: string) => invoke('phone:wifi', address),
  updateSetting: <K extends keyof Settings>(key: K, value: Settings[K]) =>
    invoke('phone:setting', key, value),
  clearActivity: () => invoke('phone:activity:clear'),
  subscribe: (listener: (event: ServerEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: ServerEvent): void => {
      listener(payload);
    };
    ipcRenderer.on('phone:event', wrapped);
    return () => ipcRenderer.removeListener('phone:event', wrapped);
  },
  onNavigate: (listener: (view: string) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, view: string): void => {
      listener(view);
    };
    ipcRenderer.on('phone:navigate', wrapped);
    return () => ipcRenderer.removeListener('phone:navigate', wrapped);
  },
  getUpdateStatus: () => invoke('phone:update:status'),
  openUpdate: () => invoke('phone:update:open'),
  onUpdate: (listener: (status: UpdateStatus) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: UpdateStatus): void => {
      listener(status);
    };
    ipcRenderer.on('phone:update', wrapped);
    return () => ipcRenderer.removeListener('phone:update', wrapped);
  },
};

contextBridge.exposeInMainWorld('phone', api);
