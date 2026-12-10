import type { LocalVisionStatus } from '../../shared/types';

const PREFERRED_VISION_MODELS = [
  'qwen3-vl:8b-instruct',
  'qwen3-vl:4b-instruct',
  'qwen3-vl:8b',
  'qwen3-vl',
  'qwen2.5vl:7b',
  'qwen2.5vl',
];

const VISION_MODEL_RE = /qwen.*vl|gui-owl|ui-tars|vision|llava|minicpm-v/i;
const DESTRUCTIVE_RE =
  /(delete|remove|uninstall|reset|erase|format|wipe|buy|purchase|payment|pay\b|withdraw|deposit|transfer|logout|log\s?out|sign\s?out|deactivate|factory)/i;

const DEFAULT_KEEP_ALIVE = '60s';
const DEFAULT_KEEP_ALIVE_SECONDS = 60;

export interface VisionGrounderOptions {
  endpoint?: string;
  preferredModel?: string;
  fetchImpl?: typeof fetch;
}

export interface VisionGroundInput {
  goal: string;
  imageBase64: string;
  width: number;
  height: number;
  model?: string;
}

export interface VisionGroundOutput {
  model: string;
  found: boolean;
  label: string;
  reason: string;
  confidence: number;
  destructive: boolean;
  pixel: { x: number; y: number } | null;
  normalized: { x: number; y: number } | null;
  bounds: { x: number; y: number; width: number; height: number } | null;
}

interface RawGroundJson {
  found?: unknown;
  label?: unknown;
  reason?: unknown;
  confidence?: unknown;
  destructive?: unknown;
  x?: unknown;
  y?: unknown;
  box?: unknown;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isVisionModel(name: string): boolean {
  return VISION_MODEL_RE.test(name);
}

function pickBestVisionModel(installed: string[], override?: string): string | null {
  if (override && installed.includes(override)) return override;
  for (const preferred of PREFERRED_VISION_MODELS) {
    const exact = installed.find((name) => name === preferred);
    if (exact) return exact;
    const prefixed = installed.find((name) => name.startsWith(`${preferred}:`));
    if (prefixed) return prefixed;
  }
  return installed[0] ?? null;
}

function extractJsonObject(raw: string): RawGroundJson {
  const trimmed = raw.trim();
  const tryParse = (text: string): RawGroundJson | null => {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as RawGroundJson;
      }
    } catch {
      // Try extracting embedded JSON block below.
    }
    return null;
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) {
    const inside = tryParse(fenced[1].trim());
    if (inside) return inside;
  }

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const sliced = tryParse(trimmed.slice(start, end + 1));
    if (sliced) return sliced;
  }

  throw new Error('Local vision model did not return valid JSON coordinates.');
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const SYSTEM_PROMPT = [
  'You are a mobile GUI element grounder.',
  'Given a phone screenshot and a user goal, locate the single UI control that best advances the goal.',
  'Use a normalized 0..1000 coordinate grid where (0,0) is top-left and (1000,1000) is bottom-right.',
  'Return strictly one JSON object with keys:',
  '{"found": boolean, "label": string, "reason": string, "confidence": number, "destructive": boolean, "x": number, "y": number, "box": [x1, y1, x2, y2]}',
  'Mark destructive=true for irreversible actions (delete, erase, reset, buy, pay, transfer, logout, uninstall).',
  'If no suitable element is visible, set found=false, confidence=0, x=0, y=0, box=[0,0,0,0].',
].join(' ');

/**
 * Local Ollama Vision GUI grounder (`127.0.0.1:11434`) with 60s idle-unloading
 * and destructive-action classification for Pixel/Canvas/Flutter/Unity apps.
 */
export class LocalVisionGrounder {
  private readonly endpoint: string;
  private readonly preferredModel: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: VisionGrounderOptions = {}) {
    this.endpoint = (
      options.endpoint ??
      process.env.PHONEEXPLORER_OLLAMA_URL ??
      'http://127.0.0.1:11434'
    ).replace(/\/$/, '');
    this.preferredModel = options.preferredModel ?? process.env.PHONEEXPLORER_VISION_MODEL;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async status(): Promise<LocalVisionStatus> {
    try {
      const response = await this.fetchImpl(`${this.endpoint}/api/tags`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) {
        return {
          available: false,
          endpoint: this.endpoint,
          model: null,
          installedModels: [],
          keepAliveSeconds: DEFAULT_KEEP_ALIVE_SECONDS,
          error: `Ollama returned HTTP ${response.status}`,
        };
      }
      const data = (await response.json()) as { models?: Array<{ name?: unknown }> };
      const allModels = Array.isArray(data.models)
        ? data.models
            .map((entry) => (typeof entry?.name === 'string' ? entry.name.trim() : ''))
            .filter(Boolean)
        : [];
      const installedModels = allModels.filter(
        (name) => isVisionModel(name) || name === this.preferredModel,
      );
      const model = pickBestVisionModel(installedModels, this.preferredModel);
      return {
        available: true,
        endpoint: this.endpoint,
        model,
        installedModels,
        keepAliveSeconds: DEFAULT_KEEP_ALIVE_SECONDS,
        error: model
          ? undefined
          : 'No local vision model found in Ollama. Pull qwen3-vl:8b-instruct or qwen2.5vl:7b.',
      };
    } catch (error) {
      return {
        available: false,
        endpoint: this.endpoint,
        model: null,
        installedModels: [],
        keepAliveSeconds: DEFAULT_KEEP_ALIVE_SECONDS,
        error: `Ollama is unreachable at ${this.endpoint}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  async ground(input: VisionGroundInput): Promise<VisionGroundOutput> {
    const goal = input.goal.trim();
    if (!goal) throw new Error('A grounding goal is required.');
    const width = Math.max(1, Math.round(input.width));
    const height = Math.max(1, Math.round(input.height));

    let model = input.model?.trim() || '';
    if (!model) {
      const current = await this.status();
      if (!current.available) {
        throw new Error(current.error ?? `Ollama is unreachable at ${this.endpoint}.`);
      }
      if (!current.model) {
        throw new Error(
          current.error ??
            'No local vision model installed. Run: ollama pull qwen3-vl:8b-instruct',
        );
      }
      model = current.model;
    }

    const response = await this.fetchImpl(`${this.endpoint}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        keep_alive: DEFAULT_KEEP_ALIVE,
        format: 'json',
        options: { temperature: 0, num_ctx: 8192, num_predict: 1024 },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: `Goal: ${goal}\nPhone screen resolution: ${width}x${height}. Return JSON only.`,
            images: [input.imageBase64],
          },
        ],
      }),
      signal: AbortSignal.timeout(90_000),
    }).catch((error: unknown) => {
      throw new Error(
        `Ollama vision request failed at ${this.endpoint}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `Ollama returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`,
      );
    }

    const payload = (await response.json()) as {
      model?: unknown;
      done_reason?: unknown;
      message?: { content?: unknown; thinking?: unknown };
    };
    const content = typeof payload.message?.content === 'string' ? payload.message.content : '';
    const thinking =
      typeof payload.message?.thinking === 'string' ? payload.message.thinking : '';
    let parsed: RawGroundJson;
    try {
      parsed = content.trim() ? extractJsonObject(content) : extractJsonObject(thinking);
    } catch (error) {
      if (payload.done_reason === 'length') {
        throw new Error(
          'Local vision model hit token limit before returning valid JSON coordinates.',
        );
      }
      throw error;
    }

    const found = parsed.found !== false;
    const label =
      typeof parsed.label === 'string' && parsed.label.trim()
        ? parsed.label.trim().slice(0, 120)
        : goal.slice(0, 120);
    const reason =
      typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 300) : '';
    const confidence = clamp(toFiniteNumber(parsed.confidence) ?? (found ? 0.5 : 0), 0, 1);

    const boxArr = Array.isArray(parsed.box) ? parsed.box.map(toFiniteNumber) : [];
    const hasBox = boxArr.length === 4 && boxArr.every((value): value is number => value !== null);
    let boxNorm: [number, number, number, number] | null = null;
    if (hasBox) {
      const x1 = clamp(Math.min(boxArr[0]!, boxArr[2]!), 0, 1000);
      const y1 = clamp(Math.min(boxArr[1]!, boxArr[3]!), 0, 1000);
      const x2 = clamp(Math.max(boxArr[0]!, boxArr[2]!), 0, 1000);
      const y2 = clamp(Math.max(boxArr[1]!, boxArr[3]!), 0, 1000);
      boxNorm = [x1, y1, x2, y2];
    }

    const rawX = toFiniteNumber(parsed.x);
    const rawY = toFiniteNumber(parsed.y);
    const normX =
      rawX !== null ? clamp(rawX, 0, 1000) : boxNorm ? (boxNorm[0] + boxNorm[2]) / 2 : null;
    const normY =
      rawY !== null ? clamp(rawY, 0, 1000) : boxNorm ? (boxNorm[1] + boxNorm[3]) / 2 : null;

    const validCoords = found && normX !== null && normY !== null;
    const pixel = validCoords
      ? {
          x: clamp(Math.round((normX! / 1000) * width), 0, Math.max(0, width - 1)),
          y: clamp(Math.round((normY! / 1000) * height), 0, Math.max(0, height - 1)),
        }
      : null;

    const normalized =
      validCoords && pixel
        ? {
            x: Number((pixel.x / width).toFixed(4)),
            y: Number((pixel.y / height).toFixed(4)),
          }
        : null;

    let bounds: { x: number; y: number; width: number; height: number } | null = null;
    if (validCoords && pixel) {
      if (boxNorm && boxNorm[2] > boxNorm[0] && boxNorm[3] > boxNorm[1]) {
        const bx = clamp(Math.round((boxNorm[0] / 1000) * width), 0, Math.max(0, width - 1));
        const by = clamp(Math.round((boxNorm[1] / 1000) * height), 0, Math.max(0, height - 1));
        const bw = Math.max(16, Math.round(((boxNorm[2] - boxNorm[0]) / 1000) * width));
        const bh = Math.max(16, Math.round(((boxNorm[3] - boxNorm[1]) / 1000) * height));
        bounds = {
          x: bx,
          y: by,
          width: Math.min(width - bx, bw),
          height: Math.min(height - by, bh),
        };
      } else {
        const half = Math.max(24, Math.round(Math.min(width, height) * 0.04));
        const bx = clamp(pixel.x - half, 0, Math.max(0, width - 1));
        const by = clamp(pixel.y - half, 0, Math.max(0, height - 1));
        bounds = {
          x: bx,
          y: by,
          width: Math.min(width - bx, half * 2),
          height: Math.min(height - by, half * 2),
        };
      }
    }

    const destructive =
      parsed.destructive === true || DESTRUCTIVE_RE.test(label) || DESTRUCTIVE_RE.test(reason);

    return {
      model: typeof payload.model === 'string' ? payload.model : model,
      found: Boolean(validCoords),
      label,
      reason,
      confidence: validCoords ? confidence : 0,
      destructive,
      pixel,
      normalized,
      bounds,
    };
  }

  /** Ask Ollama to unload the vision model immediately from unified memory. */
  async unload(model?: string): Promise<void> {
    const target = model ?? (await this.status()).model;
    if (!target) return;
    await this.fetchImpl(`${this.endpoint}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: target, keep_alive: 0 }),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
  }
}
