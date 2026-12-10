import { describe, expect, it } from 'vitest';
import { ArtemisClient } from '../artemis';

describe('ArtemisClient', () => {
  it('returns offline status gracefully when daemon is unreachable', async () => {
    const client = new ArtemisClient({
      repoDir: '/nonexistent/artemis-path',
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });

    const status = await client.getStatus();
    expect(status.installed).toBe(false);
    expect(status.reachable).toBe(false);
    expect(status.status).toBe('offline');
    expect(status.running).toBe(false);
  });

  it('parses active tasks, profile, and configured providers from daemon status', async () => {
    const client = new ArtemisClient({
      repoDir: '/nonexistent/artemis-path',
      fetchImpl: async (url) => {
        if (String(url).endsWith('/api/status')) {
          return new Response(
            JSON.stringify({
              status: 'running',
              goal: 'Check battery settings',
              session_id: 'sess-123',
              model_info: { profile: 'flash', provider: 'ollama', id: 'qwen3-vl:8b' },
              active_tasks: [
                {
                  device_id: 'R3CX20LQRAX',
                  session_id: 'sess-123',
                  goal: 'Check battery settings',
                  pid: 4242,
                  ingress: 'phoneexplorer',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            providers: [
              { name: 'google', configured: false },
              { name: 'openai', configured: true },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const status = await client.getStatus();
    expect(status.reachable).toBe(true);
    expect(status.running).toBe(true);
    expect(status.sessionId).toBe('sess-123');
    expect(status.profile).toBe('flash');
    expect(status.configuredProviders).toEqual(['openai', 'ollama:qwen3-vl:8b']);
    expect(status.activeTasks).toHaveLength(1);
    expect(status.activeTasks[0]?.deviceId).toBe('R3CX20LQRAX');
  });

  it('surfaces HTTP 409 lock-screen errors without throwing on runTask', async () => {
    const client = new ArtemisClient({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ detail: 'Android device R3CX20LQRAX is locked.' }),
          { status: 409 },
        ),
    });

    const result = await client.runTask({
      goal: 'Open Settings',
      profile: 'flash',
      deviceSerial: 'R3CX20LQRAX',
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe('locked');
    expect(result.error).toContain('locked');
  });

  it('submits runTask and fetches normalized session steps', async () => {
    const client = new ArtemisClient({
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/api/run')) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          expect(body.device_serial).toBe('R3CX20LQRAX');
          expect(body.ingress).toBe('phoneexplorer');
          return new Response(
            JSON.stringify({
              status: 'queued',
              tasks: [
                {
                  session_id: 'sess-999',
                  goal: 'Open Battery',
                  profile: 'pro',
                  device_serial: 'R3CX20LQRAX',
                  status: 'queued',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (String(url).endsWith('/api/sessions/sess-999')) {
          return new Response(
            JSON.stringify({
              session_id: 'sess-999',
              status: 'completed',
              goal: 'Open Battery',
              profile: 'pro',
              device_id: 'R3CX20LQRAX',
              final_response: 'Battery is at 84%.',
            }),
            { status: 200 },
          );
        }
        if (String(url).endsWith('/api/sessions/sess-999/steps')) {
          return new Response(
            JSON.stringify([
              {
                step_number: 1,
                action_taken: { action: 'tap', target_text: 'Settings' },
                last_execution_result: { status: 'success' },
              },
            ]),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status: 'stopped', session_id: 'sess-999' }), { status: 200 });
      },
    });

    const run = await client.runTask({
      goal: 'Open Battery',
      profile: 'pro',
      deviceSerial: 'R3CX20LQRAX',
    });
    expect(run).toEqual({
      ok: true,
      status: 'queued',
      sessionId: 'sess-999',
      goal: 'Open Battery',
      profile: 'pro',
      deviceSerial: 'R3CX20LQRAX',
    });

    const summary = await client.getSession('sess-999');
    expect(summary.ok).toBe(true);
    expect(summary.status).toBe('completed');
    expect(summary.stepCount).toBe(1);
    expect(summary.steps[0]?.label).toBe('tap: Settings');
    expect(summary.finalResponse).toBe('Battery is at 84%.');

    const stopped = await client.stopTask({ sessionId: 'sess-999' });
    expect(stopped).toEqual({ ok: true, status: 'stopped', sessionId: 'sess-999' });
  });
});
