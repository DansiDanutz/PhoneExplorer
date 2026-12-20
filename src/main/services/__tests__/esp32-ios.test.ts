import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { ANDROID_KEY, type MirrorVideoPacket } from '../../../shared/mirror-keys';
import {
  AnnexBNalSplitter,
  ESP32_MAX_ABS,
  Esp32HidClient,
  Esp32VideoStream,
  H264_CODEC_ID,
  androidKeyToEsp32Command,
  relativePointerDelta,
} from '../esp32-ios';

describe('AnnexBNalSplitter', () => {
  it('emits SPS+PPS configuration followed by IDR and non-IDR video packets across split chunks', () => {
    const splitter = new AnnexBNalSplitter();
    const sps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f]);
    const pps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80]);
    const idr = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21]);
    const pFrame = Buffer.from([0x00, 0x00, 0x01, 0x41, 0x9a, 0x22, 0x33]);

    const stream = Buffer.concat([sps, pps, idr, pFrame]);
    const firstHalf = splitter.push(stream.subarray(0, 14));
    const secondHalf = splitter.push(stream.subarray(14));
    const tail = splitter.end();
    const all = [...firstHalf, ...secondHalf, ...tail];

    expect(all).toHaveLength(3);
    expect(all[0]?.type).toBe('configuration');
    expect(all[1]).toMatchObject({ type: 'data', keyframe: true });
    expect(all[2]).toMatchObject({ type: 'data', keyframe: false });
    expect(splitter.latestConfig()?.type).toBe('configuration');
  });
});

describe('Esp32HidClient & Esp32VideoStream', () => {
  it('translates normalized taps, swipes, keys, and chunked text into ESP32 TCP HID commands', async () => {
    const received: string[] = [];
    const server = net.createServer((socket) => {
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          received.push(line);
          socket.write(line === 'key bad' ? 'err unknown key\n' : 'ok\n');
          idx = buf.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;

    try {
      const client = new Esp32HidClient({
        id: 'test-esp32',
        name: 'iPhone 16 Pro (ESP32)',
        host: '127.0.0.1',
        videoPort: 7201,
        controlPort: port,
        pointerMode: 'abs',
      });

      expect(await client.ping()).toBe(true);
      await client.tap(0.5, 0.25);
      await client.press('home');
      await client.pressAndroidKey(ANDROID_KEY.DEL);
      await client.pressAndroidKey(ANDROID_KEY.ENTER, 0x1000);
      await client.typeText('Hello world from PhoneExplorer v0.4.0 Next Level!');

      expect(received).toContain(`abs ${Math.round(0.5 * ESP32_MAX_ABS)} ${Math.round(0.25 * ESP32_MAX_ABS)}`);
      await client.typeText('a\r\na\n\nb');
      expect(received.slice(-6)).toEqual(['type a', 'key enter', 'type a', 'key enter', 'key enter', 'type b']);
      expect(received).toContain('click');
      expect(received).toContain('homescreen');
      expect(received).toContain('key backspace');
      expect(received).toContain('key cmd+enter');
      expect(androidKeyToEsp32Command(ANDROID_KEY.TAB)).toBe('key tab');
      expect(androidKeyToEsp32Command(ANDROID_KEY.DPAD_DOWN)).toBe('key down');
      const typeLines = received.filter((line) => line.startsWith('type '));
      expect(typeLines.length).toBeGreaterThanOrEqual(2);

      await expect(client.sendCommand('key bad')).rejects.toThrow(/unknown key/);
    } finally {
      server.close();
    }
  });

  it('streams H.264 Annex-B video over TCP :7201 into MirrorSink', async () => {
    const packets: MirrorVideoPacket[] = [];
    const statuses: Array<{ status: string; codec?: number }> = [];

    const server = net.createServer((socket) => {
      const sps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1e]);
      const pps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80]);
      const idr = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84]);
      socket.write(Buffer.concat([sps, pps, idr]));
      socket.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;

    try {
      const stream = new Esp32VideoStream({
        onStatus: (status, _msg, codec) => statuses.push({ status, codec }),
        onVideo: (packet) => packets.push(packet),
        onLog: () => undefined,
      });
      await stream.start({
        id: 'vid',
        name: 'ESP32 Video',
        host: '127.0.0.1',
        videoPort: port,
        controlPort: 7202,
        pointerMode: 'abs',
      });
      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(statuses.some((s) => s.status === 'live' && s.codec === H264_CODEC_ID)).toBe(true);
      expect(packets.some((p) => p.type === 'configuration')).toBe(true);
      expect(packets.some((p) => p.type === 'data' && p.keyframe === true)).toBe(true);
    } finally {
      server.close();
    }
  });
});

it('preserves fractional pointer movement across small drag steps', () => {
  let total = 0;
  for (let n = 200; n < 300; n++) total += relativePointerDelta(n / 1000, (n + 1) / 1000);
  expect(total).toBe(32);
  expect(total).toBe(relativePointerDelta(0.2, 0.3));
});
