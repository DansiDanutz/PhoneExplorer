/**
 * Streamable HTTP MCP JSON-RPC 2.0 handler served at `POST /mcp` on the loopback bridge
 * (and securely reachable remotely over Tailscale Serve HTTPS with bearer token auth).
 */

export type HttpMcpDispatch = (
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, string>,
) => Promise<Record<string, unknown>>;

export interface HttpMcpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint: boolean; destructiveHint: boolean };
}

const DEVICE_ID_PROP = {
  deviceId: { type: 'string', description: 'Optional target device id or serial (from phone_status).' },
};

export const HTTP_MCP_TOOLS: HttpMcpToolDef[] = [
  {
    name: 'phone_status',
    description: 'Show the connected PhoneExplorer devices, active device and screenshot folder.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'phone_select_device',
    description: 'Select an active PhoneExplorer device by id or serial.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_refresh',
    description: 'Refresh connected phones and return the updated device list.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'phone_screenshot',
    description: 'Capture the target phone screen, save it to the Library, and return the PNG.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, label: { type: 'string' }, caption: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_tap',
    description: 'Tap normalized coordinates (0..1) on the target phone.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, x: { type: 'number' }, y: { type: 'number' } },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_swipe',
    description: 'Swipe normalized coordinates (0..1) on the target phone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        x1: { type: 'number' },
        y1: { type: 'number' },
        x2: { type: 'number' },
        y2: { type: 'number' },
        durationMs: { type: 'number' },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_key',
    description: 'Press a navigation/hardware key on the target phone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        key: { type: 'string', enum: ['home', 'back', 'recents', 'power', 'wake', 'volume_up', 'volume_down'] },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_launch_app',
    description: 'Launch an app package/bundle id on the target phone.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, package: { type: 'string' } },
      required: ['package'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_dump_ui',
    description: 'Return the UI hierarchy of the target Android phone.',
    inputSchema: { type: 'object', properties: { ...DEVICE_ID_PROP }, additionalProperties: false },
  },
  {
    name: 'phone_snapshot',
    description: 'Snapshot interactive elements with @refs (plus optional OCR fallback).',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, includeAll: { type: 'boolean' }, ocr: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_view',
    description: 'Capture a downscaled JPEG view of the live screen without saving to Library.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, maxWidth: { type: 'integer' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_tap_on',
    description: 'Tap an element by selector (text, @ref, id, role) with safety guard.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        selector: {},
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_long_press',
    description: 'Long-press an element by selector or normalized point.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        selector: {},
        x: { type: 'number' },
        y: { type: 'number' },
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_type_text',
    description: 'Type text into the focused field or selector.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, text: { type: 'string' }, selector: {} },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_wait_for',
    description: 'Wait until a selector appears or disappears.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, selector: {}, gone: { type: 'boolean' }, timeoutMs: { type: 'integer' } },
      required: ['selector'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_assert',
    description: 'Assert whether a selector is currently visible or absent.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, selector: {}, visible: { type: 'boolean' } },
      required: ['selector'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_scroll_until_visible',
    description: 'Scroll until a selector becomes visible.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        selector: {},
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        maxSwipes: { type: 'integer' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_open_url',
    description: 'Open an http/https or app deep link on the target phone.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, url: { type: 'string' } },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_run_flow',
    description: 'Run a Maestro-style multi-step automation flow.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        steps: { type: 'array', items: { type: 'object' } },
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
      },
      required: ['steps'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_ui_ground',
    description: 'Locate a control from pixels using local Ollama vision or BYOK endpoints.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        goal: { type: 'string' },
        execute: { type: 'boolean' },
        minConfidence: { type: 'number' },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        provider: { type: 'string', enum: ['ollama', 'openai-compatible', 'manina-locate'] },
        apiUrl: { type: 'string' },
        apiKey: { type: 'string' },
        model: { type: 'string' },
      },
      required: ['goal'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_audit_run',
    description: 'Run a declarative PhoneExplorer audit specification on the target phone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        spec: { type: 'object' },
        outputDir: { type: 'string' },
        skipBackend: { type: 'boolean' },
        saveToLibrary: { type: 'boolean' },
        loop: { type: 'object' },
      },
      required: ['spec'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_audit_parity',
    annotations: { readOnlyHint: false, destructiveHint: true },
    description: 'Run an audit spec sequentially on both an Android device and an iPhone and compare parity.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object' },
        iosSpec: { type: 'object' },
        androidDeviceId: { type: 'string' },
        iosDeviceId: { type: 'string' },
        skipBackend: { type: 'boolean' },
        saveToLibrary: { type: 'boolean' },
      },
      required: ['spec'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_audit_latest',
    description: 'Read the latest stored PhoneExplorer Audit Artefact & next-task handoff.',
    inputSchema: {
      type: 'object',
      properties: { spec: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_audit_list',
    description: 'List recent Audit Artefacts stored in the Library.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_cdp_targets',
    description: 'List open Chrome/WebView CDP targets on the target Android phone.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID_PROP, socket: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_cdp_inspect',
    description: 'Inspect CDP console/network/WebSocket/DOM state on the target Android phone.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID_PROP,
        urlFilter: { type: 'string' },
        socket: { type: 'string' },
        targetId: { type: 'string' },
        expression: { type: 'string' },
        observeMs: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_remote_status',
    description: 'Inspect Tailscale Remote MCP Serve status and current HTTPS endpoint.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'phone_remote_enable',
    description: 'Expose the loopback PhoneExplorer bridge via private Tailscale Serve HTTPS with a bearer token.',
    inputSchema: {
      type: 'object',
      properties: {
        httpsPort: { type: 'integer', minimum: 443, maximum: 65535 },
        ttlHours: { type: 'number', minimum: 1, maximum: 168 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_remote_disable',
    description: 'Disable the Tailscale Remote MCP HTTPS proxy and revoke active remote tokens.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'phone_remote_rotate_token',
    description: 'Rotate the Tailscale Remote MCP bearer token.',
    inputSchema: {
      type: 'object',
      properties: { ttlHours: { type: 'number', minimum: 1, maximum: 168 } },
      additionalProperties: false,
    },
  },
];

function textResult(value: unknown): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  };
}

function imageResult(dataUrl: unknown, caption?: string): Record<string, unknown> {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!match) throw new Error('The bridge returned an invalid image.');
  const content: Array<Record<string, unknown>> = [{ type: 'image', data: match[2], mimeType: match[1] }];
  if (caption) content.unshift({ type: 'text', text: caption });
  return { content };
}

const POST_MAP: Record<string, string> = {
  phone_select_device: '/v1/select',
  phone_refresh: '/v1/refresh',
  phone_tap: '/v1/tap',
  phone_swipe: '/v1/swipe',
  phone_key: '/v1/key',
  phone_launch_app: '/v1/open-app',
  phone_dump_ui: '/v1/ui',
  phone_tap_on: '/v1/tap-on',
  phone_long_press: '/v1/long-press',
  phone_type_text: '/v1/type',
  phone_wait_for: '/v1/wait-for',
  phone_assert: '/v1/assert',
  phone_scroll_until_visible: '/v1/scroll-until-visible',
  phone_open_url: '/v1/open-url',
  phone_run_flow: '/v1/flow',
  phone_cdp_targets: '/v1/cdp/targets',
  phone_cdp_inspect: '/v1/cdp/inspect',
  phone_audit_run: '/v1/audit/run',
  phone_audit_parity: '/v1/audit/parity',
  phone_remote_enable: '/v1/remote/enable',
  phone_remote_disable: '/v1/remote/disable',
  phone_remote_rotate_token: '/v1/remote/rotate',
  phone_artemis_run: '/v1/artemis/run',
  phone_artemis_stop: '/v1/artemis/stop',
  phone_record_start: '/v1/record/start',
  phone_record_stop: '/v1/record/stop',
};

async function invokeHttpTool(
  dispatch: HttpMcpDispatch,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (name === 'phone_status') return textResult(await dispatch('GET', '/v1/status'));
  if (name === 'phone_remote_status') return textResult(await dispatch('GET', '/v1/remote/status'));
  if (name === 'phone_artemis_status') return textResult(await dispatch('GET', '/v1/artemis/status'));
  if (name === 'phone_audit_latest') {
    const query: Record<string, string> | undefined =
      typeof args.spec === 'string' && args.spec.trim() ? { spec: args.spec.trim() } : undefined;
    return textResult(await dispatch('GET', '/v1/audit/latest', undefined, query));
  }
  if (name === 'phone_audit_list') {
    const query: Record<string, string> | undefined =
      args.limit !== undefined ? { limit: String(args.limit) } : undefined;
    return textResult(await dispatch('GET', '/v1/audit/list', undefined, query));
  }
  if (name === 'phone_screenshot') {
    const payload = await dispatch('POST', '/v1/screenshot', {
      label: args.label || 'MCP screenshot',
      caption: args.caption || 'Captured through HTTP MCP.',
      ...(args.deviceId ? { deviceId: args.deviceId } : {}),
    });
    const shot = payload.screenshot as { id: string; image: string };
    return imageResult(shot.image, `Saved ${shot.id}`);
  }
  if (name === 'phone_view') {
    const payload = await dispatch('POST', '/v1/view', args);
    return imageResult(payload.image, `Live view ${payload.width}×${payload.height} (not saved)`);
  }
  if (name === 'phone_snapshot') {
    const payload = await dispatch('POST', '/v1/snapshot', args);
    const ocr = Array.isArray(payload.ocr) && payload.ocr.length
      ? `\n\nOCR text:\n${(payload.ocr as Array<{ text: string; center: { x: number; y: number } }>)
          .map((box) => `${JSON.stringify(box.text)} @(${box.center.x},${box.center.y})`)
          .join('\n')}`
      : '';
    return textResult(`${payload.count} elements\n${payload.snapshot}${ocr}`);
  }
  if (name === 'phone_ui_ground') {
    const payload = await dispatch('POST', '/v1/vision/ground', args);
    const { preview, ...rest } = payload;
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: JSON.stringify(rest, null, 2) }];
    const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(preview ?? ''));
    if (match) content.push({ type: 'image', data: match[2], mimeType: match[1] });
    return { content };
  }
  const routePath = POST_MAP[name];
  if (routePath) {
    const payload = await dispatch('POST', routePath, args);
    const { ok: _ok, ...rest } = payload;
    const failed = (name === 'phone_assert' && rest.passed === false) ||
      (name === 'phone_run_flow' && (rest.report as { passed?: boolean } | undefined)?.passed === false);
    return failed ? { ...textResult(rest), isError: true } : textResult(rest);
  }
  throw new Error(`Unknown tool: ${name}`);
}

export async function handleHttpMcpMessage(
  dispatch: HttpMcpDispatch,
  message: Record<string, unknown>,
): Promise<{ isNotification: boolean; status: number; body?: unknown }> {
  const id = message.id;
  const method = typeof message.method === 'string' ? message.method : '';
  const params =
    message.params && typeof message.params === 'object' && !Array.isArray(message.params)
      ? (message.params as Record<string, unknown>)
      : {};
  const isNotification = id === undefined || id === null;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return { isNotification: true, status: 202 };
  }
  if (method === 'initialize') {
    return {
      isNotification: false,
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion:
            typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'phoneexplorer', version: '0.4.0' },
        },
      },
    };
  }
  if (method === 'ping') {
    return { isNotification: false, status: 200, body: { jsonrpc: '2.0', id, result: {} } };
  }
  if (method === 'tools/list') {
    return {
      isNotification: false,
      status: 200,
      body: { jsonrpc: '2.0', id, result: { tools: HTTP_MCP_TOOLS } },
    };
  }
  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const result = await invokeHttpTool(dispatch, toolName, args);
      return { isNotification: false, status: 200, body: { jsonrpc: '2.0', id, result } };
    } catch (error) {
      return {
        isNotification: false,
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
          },
        },
      };
    }
  }
  if (isNotification) return { isNotification: true, status: 202 };
  return {
    isNotification: false,
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
  };
}
