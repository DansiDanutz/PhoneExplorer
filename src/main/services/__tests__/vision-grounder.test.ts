import { describe, expect, it } from 'vitest';
import { LocalVisionGrounder } from '../vision-grounder';

describe('LocalVisionGrounder', () => {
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
