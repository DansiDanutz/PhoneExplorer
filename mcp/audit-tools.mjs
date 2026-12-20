const READ = { readOnlyHint: true };
const ACTION = { readOnlyHint: false, destructiveHint: true };
const SAFE_ACTION = { readOnlyHint: false, destructiveHint: false };
const DEVICE_ID = {
  deviceId: { type: 'string', description: 'Optional target device id or serial (from phone_status).' },
};

export const auditTools = [
  {
    name: 'phone_cdp_targets',
    description:
      'List open Chrome / WebView / WebAPK DevTools (CDP) pages on the active Android device via temporary ADB port forwarding.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        socket: { type: 'string', description: 'Optional DevTools socket name override (e.g. chrome_devtools_remote).' },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_cdp_inspect',
    description:
      'Attach to a Chrome/WebAPK CDP target on the active Android device to collect console errors, JS exceptions, failed HTTP requests, WebSocket state, DOM overflow metrics, and optional JS evaluation.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        urlFilter: { type: 'string', description: 'Substring or regex to pick the target tab.' },
        socket: { type: 'string' },
        targetId: { type: 'string' },
        expression: { type: 'string', description: 'Optional JS expression evaluated inside the page.' },
        observeMs: {
          type: 'number',
          minimum: 0,
          maximum: 15000,
          description: 'Milliseconds to observe live network/WS/console traffic before snapshotting.',
        },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_audit_run',
    description:
      'Execute a declarative PhoneExplorer audit specification (UI steps + CDP console/network/WebSocket health + layout overflow + optional backend audit), optionally looping until reaching the highest score, and save the artefact + screenshots to the PhoneExplorer Library for the next task.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        spec: {
          type: 'object',
          description: 'AuditSpec JSON object with name, appPackage, steps, and optional cdpUrlFilter. Host backendCommand is disabled over MCP by default.',
        },
        outputDir: { type: 'string', description: 'Optional directory under temp or the PhoneExplorer Artefacts folder to save report.json and captured PNG screenshots.' },
        skipBackend: { type: 'boolean' },
        saveToLibrary: {
          type: 'boolean',
          description: 'Save screenshots and Audit Artefact + handoff into PhoneExplorer Library (defaults to true).',
        },
        loop: {
          type: 'object',
          description: 'Loop until hitting targetScore or plateauing, always keeping the highest-scoring run.',
          properties: {
            enabled: { type: 'boolean' },
            targetScore: { type: 'number', minimum: 1, maximum: 10 },
            maxRuns: { type: 'number', minimum: 1, maximum: 20 },
            delayMs: { type: 'number', minimum: 0, maximum: 300000 },
            plateauRuns: { type: 'number', minimum: 1, maximum: 10 },
          },
          additionalProperties: false,
        },
      },
      required: ['spec'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_audit_parity',
    description:
      'Execute an AuditSpec sequentially on both an online Android phone and an online iPhone, returning step-by-step divergences, overflow deltas, and parityScore (0..10).',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: 'AuditSpec JSON object for Android (and default for iOS).' },
        iosSpec: { type: 'object', description: 'Optional iOS-specific AuditSpec override (e.g. bundleId).' },
        androidDeviceId: { type: 'string', description: 'Optional explicit Android device id or serial.' },
        iosDeviceId: { type: 'string', description: 'Optional explicit iOS device id or serial.' },
        skipBackend: { type: 'boolean' },
        saveToLibrary: { type: 'boolean' },
      },
      required: ['spec'],
      additionalProperties: false,
    },
    annotations: SAFE_ACTION,
  },
  {
    name: 'phone_audit_latest',
    description:
      'Read the latest stored PhoneExplorer Audit Artefact & next-task handoff (scorecard, open findings, screenshot Library IDs, and nextTaskPrompt).',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'string', description: 'Optional substring filter by audit spec name.' },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_audit_list',
    description: 'List recent PhoneExplorer Audit Artefacts stored in the Library.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_ui_ground',
    description:
      'Use local Ollama vision (qwen3.5:4b / qwen3-vl) or opt-in BYOK OpenAI-compatible / Manina Locate endpoints to locate a UI element directly from pixels. Dry-run by default; set execute:true to tap when safe and confident.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        goal: { type: 'string', description: 'Visible control or intent to locate, e.g. "tap Tournaments tab".' },
        execute: { type: 'boolean', description: 'Tap the grounded coordinate when safe. Defaults to false.' },
        minConfidence: { type: 'number', minimum: 0, maximum: 1 },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean', description: 'Explicit confirmation for payment/order actions in ask/auto safety modes.' },
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        provider: { type: 'string', enum: ['ollama', 'openai-compatible', 'manina-locate'] },
        apiUrl: { type: 'string', description: 'Optional BYOK OpenAI-compatible or custom Locate endpoint URL.' },
        apiKey: { type: 'string', description: 'Optional BYOK API key.' },
        model: { type: 'string', description: 'Optional vision model tag override (e.g. qwen3.5:4b).' },
      },
      required: ['goal'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_artemis_status',
    description:
      'Inspect Google ARTEMIS daemon status, configured providers, active tasks, and Accessibility Helper readiness on the active phone.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
  },
  {
    name: 'phone_artemis_run',
    description:
      'Start an autonomous Google ARTEMIS task (Flash or Pro) on the active real Android device, starting the local daemon on demand if needed.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        goal: { type: 'string', description: 'Natural-language task or QA goal for ARTEMIS.' },
        profile: { type: 'string', enum: ['flash', 'pro'] },
        verificationLevel: { type: 'string', enum: ['off', 'final', 'checkpoints', 'strict'] },
        explorerMode: { type: 'string', enum: ['flash', 'pro', 'ultra'] },
      },
      required: ['goal'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_artemis_stop',
    description: 'Stop an active Google ARTEMIS task on the active device or by sessionId.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_artemis_session',
    description: 'Fetch status, step list, and final response for a Google ARTEMIS sessionId.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    annotations: READ,
  },
];

export async function callAuditTool(name, args, { bridgeRequest, textResult }) {
  switch (name) {
    case 'phone_cdp_targets':
      return textResult(await bridgeRequest('POST', '/v1/cdp/targets', args));
    case 'phone_cdp_inspect':
      return textResult(await bridgeRequest('POST', '/v1/cdp/inspect', args, 90_000));
    case 'phone_audit_run':
      return textResult(await bridgeRequest('POST', '/v1/audit/run', args, 300_000));
    case 'phone_audit_parity':
      return textResult(await bridgeRequest('POST', '/v1/audit/parity', args, 300_000));
    case 'phone_audit_latest': {
      const qs = args?.spec ? `?spec=${encodeURIComponent(String(args.spec))}` : '';
      return textResult(await bridgeRequest('GET', `/v1/audit/latest${qs}`));
    }
    case 'phone_audit_list': {
      const qs = args?.limit !== undefined ? `?limit=${encodeURIComponent(String(args.limit))}` : '';
      return textResult(await bridgeRequest('GET', `/v1/audit/list${qs}`));
    }
    case 'phone_ui_ground': {
      const payload = await bridgeRequest('POST', '/v1/vision/ground', args);
      const { preview, ...rest } = payload;
      const content = [{ type: 'text', text: JSON.stringify(rest, null, 2) }];
      const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(preview ?? '');
      if (match) content.push({ type: 'image', data: match[2], mimeType: match[1] });
      return { content };
    }
    case 'phone_artemis_status':
      return textResult(await bridgeRequest('GET', '/v1/artemis/status'));
    case 'phone_artemis_run':
      return textResult(await bridgeRequest('POST', '/v1/artemis/run', args));
    case 'phone_artemis_stop':
      return textResult(await bridgeRequest('POST', '/v1/artemis/stop', args));
    case 'phone_artemis_session':
      return textResult(
        await bridgeRequest('GET', `/v1/artemis/session?id=${encodeURIComponent(String(args.sessionId))}`),
      );
    default:
      return null;
  }
}
