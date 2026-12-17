import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MirrorVideoPacket } from '../../../shared/mirror-keys';
import { AirPlayReceiver } from '../airplay-receiver';
import { H264_CODEC_ID } from '../esp32-ios';

describe('AirPlayReceiver subprocess adapter', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)),
    );
  });

  it('probes missing binary gracefully and pipes H.264 Annex-B stdout into MirrorSink', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'pe-airplay-mock-'));
    tempDirs.push(dir);
    const emitter = join(dir, 'fake-uxplay.mjs');

    await fs.writeFile(
      emitter,
      `
const sps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1e]);
const pps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80]);
const idr = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84]);
process.stdout.write(Buffer.concat([sps, pps, idr]));
`,
      'utf8',
    );

    const packets: MirrorVideoPacket[] = [];
    const statuses: Array<{ status: string; codec?: number }> = [];
    const receiver = new AirPlayReceiver(
      {
        onStatus: (status, _msg, codec) => statuses.push({ status, codec }),
        onVideo: (packet) => packets.push(packet),
        onLog: () => undefined,
      },
      () => '/nonexistent/uxplay',
    );

    expect(receiver.probe().available).toBe(false);

    await receiver.start({
      customPath: process.execPath,
      args: [emitter],
      receiverName: 'Studio AirPlay',
    });
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(statuses.some((s) => s.status === 'live' && s.codec === H264_CODEC_ID)).toBe(true);
    expect(packets.some((p) => p.type === 'configuration')).toBe(true);
    expect(packets.some((p) => p.type === 'data' && p.keyframe === true)).toBe(true);
    await receiver.stop();
    expect(receiver.active).toBe(false);
  });
});
