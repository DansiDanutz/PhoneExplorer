// Agent automation tools: snapshot refs (agent-device), element listing
// (mobile-mcp) and selector-driven flows with waits/assertions (Maestro).

const selectorSchema = {
  description:
    'Target element. A string is visible text ("Sign in") or a snapshot ref ("@e3"). ' +
    'An object can combine text, id (Android resource id or its suffix), role and index.',
  oneOf: [
    { type: 'string', minLength: 1, maxLength: 300 },
    {
      type: 'object',
      properties: {
        ref: { type: 'string', pattern: '^@e\\d{1,4}$' },
        text: { type: 'string', minLength: 1, maxLength: 300 },
        id: { type: 'string', minLength: 1, maxLength: 300 },
        role: { type: 'string', minLength: 1, maxLength: 300 },
        index: { type: 'integer', minimum: 0, maximum: 50 },
      },
      additionalProperties: false,
    },
  ],
};

const direction = { type: 'string', enum: ['up', 'down', 'left', 'right'] };
const ACTION = { readOnlyHint: false, destructiveHint: true };
const READ = { readOnlyHint: true };
const DEVICE_ID = {
  deviceId: { type: 'string', description: 'Optional target device id or serial (from phone_status).' },
};

const FLOW_DESCRIPTION = `Run a Maestro-style flow on the active phone in one call. Each step has exactly one command:
launchApp: "com.pkg" | openUrl: "https://… or app://…" | tapOn: selector | longPressOn: selector |
inputText: "text" | pressKey: home/back/recents/power/wake/volume_up/volume_down |
swipe: up/down/left/right (finger direction) or {x1,y1,x2,y2} | scrollUntilVisible: selector (+direction, maxSwipes) |
assertVisible: selector | assertNotVisible: selector | waitFor: selector (+timeoutMs) | wait: ms | screenshot: "label".
Add optional: true to a step to continue when it fails. Stops at the first failure and returns the screen's elements and a Library screenshot id as evidence.
Example: [{"launchApp":"com.android.settings"},{"scrollUntilVisible":"About phone"},{"tapOn":"About phone"},{"assertVisible":"Model"},{"screenshot":"about"}]`;

export const automationTools = [
  {
    name: 'phone_snapshot',
    description:
      'List the interactive and labelled elements on the phone screen as compact lines with refs (@e1, @e2…), ' +
      'role, text, resource id and normalized center. Cheaper and more precise than a screenshot; act on refs with phone_tap_on. ' +
      'Set ocr: true to also read on-screen text from pixels (games, canvases, WebViews).',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        includeAll: { type: 'boolean', description: 'Include layout containers too.' },
        ocr: { type: 'boolean', description: 'Also OCR the screen (slower).' },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_view',
    description:
      'Look at the live phone screen as a downscaled JPEG without saving it to the Library. Use for agent loops; use phone_screenshot to keep evidence.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID, maxWidth: { type: 'integer', minimum: 240, maximum: 1080, description: 'Default 540.' } },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_tap_on',
    description: 'Tap an element by visible text, resource id or snapshot ref. Falls back to OCR when the UI tree hides the text.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        selector: selectorSchema,
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_long_press',
    description: 'Long-press an element (selector) or a normalized point (x, y).',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        selector: selectorSchema,
        x: { type: 'number', minimum: 0, maximum: 1 },
        y: { type: 'number', minimum: 0, maximum: 1 },
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
      },
      anyOf: [{ required: ['selector'] }, { required: ['x', 'y'] }],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_type_text',
    description:
      'Type text into the focused field. Pass selector to tap the field first. Android adb input is ASCII only.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID, text: { type: 'string', minLength: 1, maxLength: 500 }, selector: selectorSchema },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_wait_for',
    description: 'Wait until an element appears (or disappears with gone: true). Polls the UI tree, then OCR.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        selector: selectorSchema,
        gone: { type: 'boolean' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000, description: 'Default 8000.' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_assert',
    description: 'Check once whether an element is visible (visible: true, default) or absent (visible: false).',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID, selector: selectorSchema, visible: { type: 'boolean' } },
      required: ['selector'],
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: 'phone_scroll_until_visible',
    description: 'Scroll content in a direction (default down) until the element is on screen.',
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        selector: selectorSchema,
        direction,
        maxSwipes: { type: 'integer', minimum: 1, maximum: 30, description: 'Default 8.' },
      },
      required: ['selector'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_open_url',
    description: 'Open a web URL or app deep link (myapp://…) on the active phone. file:, content:, intent: and javascript: are blocked.',
    inputSchema: {
      type: 'object',
      properties: { ...DEVICE_ID, url: { type: 'string', minLength: 3, maxLength: 2000 } },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
  {
    name: 'phone_run_flow',
    description: FLOW_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        ...DEVICE_ID,
        steps: { type: 'array', minItems: 1, maxItems: 60, items: { type: 'object' } },
        safetyMode: { type: 'string', enum: ['ask', 'auto', 'always'] },
        allowDestructive: { type: 'boolean' },
        confirmMoney: { type: 'boolean' },
      },
      required: ['steps'],
      additionalProperties: false,
    },
    annotations: ACTION,
  },
];

const ROUTES = {
  phone_snapshot: ['/v1/snapshot', 30_000],
  phone_tap_on: ['/v1/tap-on', 90_000],
  phone_long_press: ['/v1/long-press', 90_000],
  phone_type_text: ['/v1/type', 90_000],
  phone_wait_for: ['/v1/wait-for', 120_000],
  phone_assert: ['/v1/assert', 90_000],
  phone_scroll_until_visible: ['/v1/scroll-until-visible', 300_000],
  phone_open_url: ['/v1/open-url', 30_000],
  phone_run_flow: ['/v1/flow', 900_000],
};

function summarizeFlow(report) {
  const lines = report.steps.map((step) => {
    const mark = step.status === 'passed' ? 'PASS' : step.status === 'skipped' ? 'SKIP' : 'FAIL';
    const note = step.error ?? step.detail ?? '';
    return `${mark} ${step.index + 1}. ${step.command}${note ? ` — ${note}` : ''} (${step.durationMs} ms)`;
  });
  const head = `${report.passed ? 'Flow passed' : 'Flow failed'} in ${report.durationMs} ms`;
  const tail = [
    report.screenshots.length ? `Screenshots: ${report.screenshots.join(', ')}` : null,
    report.failureScreenshotId ? `Failure screenshot: ${report.failureScreenshotId}` : null,
    report.failureSnapshot ? `Screen at failure:\n${report.failureSnapshot}` : null,
  ].filter(Boolean);
  return [head, ...lines, ...tail].join('\n');
}

/** Returns an MCP result, or undefined when the tool is not an automation tool. */
export async function callAutomationTool(name, args, { bridgeRequest, textResult, imageResult }) {
  if (name === 'phone_view') {
    const payload = await bridgeRequest('POST', '/v1/view', args, 30_000);
    return imageResult(payload.image, `Live view ${payload.width}×${payload.height} (not saved)`);
  }
  const route = ROUTES[name];
  if (!route) return undefined;
  const payload = await bridgeRequest('POST', route[0], args, route[1]);
  if (name === 'phone_snapshot') {
    const ocr = payload.ocr?.length
      ? `\n\nOCR text:\n${payload.ocr.map((box) => `${JSON.stringify(box.text)} @(${box.center.x},${box.center.y})`).join('\n')}`
      : '';
    return textResult(`${payload.count} elements\n${payload.snapshot}${ocr}`);
  }
  if (name === 'phone_run_flow') {
    const result = textResult(summarizeFlow(payload.report));
    return payload.report.passed ? result : { ...result, isError: true };
  }
  if (name === 'phone_assert' && !payload.passed) {
    return { ...textResult(payload), isError: true };
  }
  const { ok: _ok, ...rest } = payload;
  return textResult(rest);
}
