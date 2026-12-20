import { describe, expect, it } from 'vitest';
import { LocalVisionGrounder } from '../vision-grounder';

describe('LocalVisionGrounder', () => {
  it('prioritizes Apache-2.0 qwen3.5:4b over larger models when installed', async () => {
    const grounder = new LocalVisionGrounder({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            models: [
              { name: 'qwen3:8b' },
              { name: 'qwen3-vl:8b-instruct' },
              { name: 'qwen3.5:4b' },
            ],
          }),
          { status: 200 },
        ),
    });

    const st = await grounder.status();
    expect(st.available).toBe(true);
    expect(st.model).toBe('qwen3.5:4b');
    expect(st.installedModels).toEqual(['qwen3-vl:8b-instruct', 'qwen3.5:4b']);
  });

  it('selects qwen3-vl:8b-instruct over qwen3-vl:8b and filters non-vision models', async () => {
    const grounder = new LocalVisionGrounder({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            models: [
              { name: 'qwen3:8b' },
              { name: 'qwen2.5vl:7b' },
              { name: 'qwen3-vl:8b' },
              { name: 'qwen3-vl:8b-instruct' },
            ],
          }),
          { status: 200 },
        ),
    });

    const st = await grounder.status();
    expect(st.available).toBe(true);
    expect(st.model).toBe('qwen3-vl:8b-instruct');
    expect(st.installedModels).toEqual(['qwen2.5vl:7b', 'qwen3-vl:8b', 'qwen3-vl:8b-instruct']);
    expect(st.keepAliveSeconds).toBe(60);
  });

  it('sends keep_alive=60s and maps 0..1000 coordinates to native phone pixels', async () => {
    let capturedBody: Record<string, unknown> = {};
    let sawChat = false;
    const grounder = new LocalVisionGrounder({
      preferredModel: 'qwen3-vl:8b',
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/api/tags')) {
          return new Response(JSON.stringify({ models: [{ name: 'qwen3-vl:8b' }] }), { status: 200 });
        }
        sawChat = true;
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            model: 'qwen3-vl:8b',
            message: {
              content: JSON.stringify({
                found: true,
                label: 'Tournaments',
                reason: 'Bottom navigation tab for tournaments',
                confidence: 0.92,
                destructive: false,
                x: 500,
                y: 900,
                box: [400, 860, 600, 940],
              }),
            },
          }),
          { status: 200 },
        );
      },
    });

    const res = await grounder.ground({
      goal: 'tap Tournaments tab',
      imageBase64: 'ZmFrZQ==',
      width: 1440,
      height: 3120,
    });

    expect(sawChat).toBe(true);
    expect(capturedBody.keep_alive).toBe('60s');
    expect(capturedBody.format).toBe('json');
    expect(capturedBody.think).toBe(false);
    expect(capturedBody.options).toEqual({ temperature: 0, num_ctx: 8192, num_predict: 1024 });
    expect(res.found).toBe(true);
    expect(res.label).toBe('Tournaments');
    expect(res.destructive).toBe(false);
    expect(res.pixel).toEqual({ x: 720, y: 2808 });
    expect(res.bounds).toEqual({ x: 576, y: 2683, width: 288, height: 250 });
  });

  it('parses compact bbox_2d JSON emitted by Qwen3.5 grounding models', async () => {
    const grounder = new LocalVisionGrounder({
      preferredModel: 'qwen3.5:4b',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: 'qwen3.5:4b',
            message: {
              content: JSON.stringify({ bbox_2d: [200, 400, 400, 600] }),
            },
          }),
          { status: 200 },
        ),
    });

    const res = await grounder.ground({
      goal: 'tap Wi-Fi',
      imageBase64: 'ZmFrZQ==',
      width: 1000,
      height: 2000,
      model: 'qwen3.5:4b',
    });

    expect(res.found).toBe(true);
    expect(res.pixel).toEqual({ x: 300, y: 1000 });
    expect(res.bounds).toEqual({ x: 200, y: 800, width: 200, height: 400 });
  });

  it('supports opt-in BYOK Manina Locate API with image-to-device scaling and on_screen=false', async () => {
    let authHeader = '';
    const grounder = new LocalVisionGrounder({
      apiKey: '',
      fetchImpl: async (_url, init) => {
        authHeader = (init?.headers as Record<string, string>)?.authorization ?? '';
        return new Response(
          JSON.stringify({
            on_screen: true,
            point: { x: 360, y: 800 },
          }),
          { status: 200 },
        );
      },
    });

    const hit = await grounder.ground({
      goal: 'Login button',
      imageBase64: 'ZmFrZQ==',
      width: 1440,
      height: 3200,
      imageWidth: 720,
      imageHeight: 1600,
      provider: 'manina-locate',
      apiKey: 'hsk_live_test',
    });
    expect(authHeader).toBe('Bearer hsk_live_test');
    expect(hit.found).toBe(true);
    expect(hit.pixel).toEqual({ x: 720, y: 1600 });

    const offScreen = new LocalVisionGrounder({
      fetchImpl: async () => new Response(JSON.stringify({ on_screen: false }), { status: 200 }),
    });
    const miss = await offScreen.ground({
      goal: 'Missing button',
      imageBase64: 'ZmFrZQ==',
      width: 1080,
      height: 2400,
      provider: 'manina-locate',
      apiKey: 'hsk_live_test',
    });
    expect(miss.found).toBe(false);
    expect(miss.pixel).toBeNull();
  });

  it('supports opt-in BYOK OpenAI-compatible vision endpoints and refuses missing keys', async () => {
    const grounder = new LocalVisionGrounder({
      apiKey: '',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [
              {
                message: {
                  content: '{"found":true,"label":"Continue","confidence":0.95,"x":500,"y":750}',
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });

    await expect(
      grounder.ground({
        goal: 'Continue',
        imageBase64: 'ZmFrZQ==',
        width: 1080,
        height: 2400,
        provider: 'manina-locate',
      }),
    ).rejects.toThrow(/requires a user-supplied API key/i);

    await expect(
      grounder.ground({
        goal: 'Continue',
        imageBase64: 'ZmFrZQ==',
        width: 1080,
        height: 2400,
        provider: 'openai-compatible',
        apiUrl: 'https://api.example.com/v1',
      }),
    ).rejects.toThrow(/requires a user-supplied apiKey/i);

    const res = await grounder.ground({
      goal: 'Continue',
      imageBase64: 'ZmFrZQ==',
      width: 1080,
      height: 2400,
      provider: 'openai-compatible',
      apiUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test-123',
    });
    expect(res.found).toBe(true);
    expect(res.pixel).toEqual({ x: 540, y: 1800 });
    const local = await grounder.ground({
      goal: 'Continue', imageBase64: 'ZmFrZQ==', width: 1080, height: 2400,
      provider: 'openai-compatible', apiUrl: 'http://localhost:1234/v1',
    });
    expect(local.found).toBe(true);
    expect(res.model).toBe('gpt-4o-mini');
  });

  it('flags destructive actions even if the model omits destructive=true', async () => {
    const grounder = new LocalVisionGrounder({
      preferredModel: 'qwen3-vl:8b',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: 'qwen3-vl:8b',
            message: {
              content:
                '```json\n{"found": true, "label": "Delete Account", "reason": "Removes user data", "confidence": 0.9, "destructive": false, "x": 500, "y": 500}\n```',
            },
          }),
          { status: 200 },
        ),
    });

    const res = await grounder.ground({
      goal: 'delete account',
      imageBase64: 'ZmFrZQ==',
      width: 1080,
      height: 2400,
      model: 'qwen3-vl:8b',
    });

    expect(res.destructive).toBe(true);
    expect(res.pixel).toEqual({ x: 540, y: 1200 });
  });

  it('reports offline Ollama cleanly without throwing from status()', async () => {
    const grounder = new LocalVisionGrounder({
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const st = await grounder.status();
    expect(st.available).toBe(false);
    expect(st.model).toBeNull();
    expect(st.error).toContain('ECONNREFUSED');
  });
});

it.each(['manina-locate', 'openai-compatible'] as const)('keeps %s credentials on the configured HTTPS host', async provider => {
  let sent = false;
  const grounder = new LocalVisionGrounder({
    apiKey: 'fixture', apiUrl: 'https://trusted.example/v1',
    fetchImpl: async () => { sent = true; throw new Error('unexpected network request'); },
  });
  const input = { goal: 'test', imageBase64: 'Zg==', width: 10, height: 10, provider };
  await expect(grounder.ground({ ...input, apiUrl: 'https://other.example' })).rejects.toThrow(/apiKey/i);
  await expect(grounder.ground({ ...input, apiKey: 'explicit', apiUrl: 'http://other.example' })).rejects.toThrow(/https/i);
  expect(sent).toBe(false);
});
