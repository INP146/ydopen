import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { expandMotionPreview } from '../shared/screenPreview.js';
import type { ScreenStreamPacket, ServiceSaveRequest } from '../shared/ipc.js';
import type { AdbClient } from './adbClient.js';
import {
  UsbAgentClient,
  Yds2StreamParser,
  decompressLz4Block,
  parseAdbForwardList,
} from './agentClient.js';

describe('parseAdbForwardList', () => {
  it('extracts the forwarded localhost port for the matching serial and remote port', () => {
    const sample = [
      'SYNTHETIC0000002 tcp:51002 tcp:19461',
      'SYNTHETIC0000001 tcp:54321 tcp:19461',
      '',
    ].join('\n');

    expect(parseAdbForwardList(sample, 'SYNTHETIC0000001', 19461)).toBe(54321);
    expect(parseAdbForwardList(sample, 'SYNTHETIC0000003', 19461)).toBeNull();
  });
});

describe('UsbAgentClient services', () => {
  it('uses the generic service and authorization routes and surfaces agent errors', async () => {
    const calls: string[] = [];
    const request: ServiceSaveRequest = {
      definition: {
        schema: 1,
        name: '示例',
        description: '',
        exec: ['/userdisk/apps/demo'],
        workingDirectory: null,
        environment: {},
        restart: 'on-failure',
        stopTimeoutSec: 10,
      },
      createOnly: true,
      makeExecutable: true,
    };
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        // Agent 会把带 Origin 的请求当作网页请求拒绝。
        expect(req.headers.origin).toBeUndefined();
        const body = Buffer.concat(chunks).toString('utf8');
        calls.push(`${req.method} ${req.url} ${body}`.trim());
        const missing = req.url?.startsWith('/services/nope');
        res.writeHead(missing ? 404 : 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(missing ? { error: '没有名为 nope 的服务' } : { services: [], customPaused: null }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const client = UsbAgentClient.forLocalPort((server.address() as AddressInfo).port);
      expect(await client.listServices()).toEqual({ services: [], customPaused: null });
      await client.controlService('usb-adb', 'restart');
      await client.saveService('demo', request);
      await client.getService('demo');
      await client.deleteService('demo');
      await client.resumeCustomServices();
      await client.getAccess();
      await client.listSshKeys();
      await client.listAdbKeys();
      await expect(client.controlService('nope', 'start')).rejects.toThrow('没有名为 nope 的服务');
      expect(calls).toEqual([
        'GET /services',
        'POST /services/usb-adb/action {"action":"restart"}',
        `PUT /services/demo ${JSON.stringify(request)}`,
        'GET /services/demo',
        'DELETE /services/demo',
        'POST /service-manager/resume',
        'GET /auth',
        'GET /auth/ssh/keys',
        'GET /auth/adb/keys',
        'POST /services/nope/action {"action":"start"}',
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('UsbAgentClient YDS2 LZ4 screen stream & touch input endpoints', () => {
  it('consumes persistent YDS2 LZ4 stream packets and posts input events without spawning adb when port is cached', async () => {
    const lz4Payload = Buffer.from([
      0x48, // literal len = 4, match len = 8 + 4 = 12
      0x12,
      0x34,
      0x56,
      0xff,
      0x04,
      0x00,
    ]);
    const pkt = Buffer.alloc(20 + lz4Payload.length);
    pkt.write('YDS2', 0, 'ascii');
    pkt.writeUInt16LE(10, 4);
    pkt.writeUInt16LE(20, 6);
    pkt.writeUInt16LE(2, 8);
    pkt.writeUInt16LE(2, 10);
    pkt.writeUInt8(0x03, 12);
    pkt.writeUInt8(128, 13);
    pkt.writeUInt16LE(35, 14);
    pkt.writeUInt32LE(lz4Payload.length, 16);
    lz4Payload.copy(pkt, 20);

    const receivedInputs: unknown[] = [];

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/debug/screen/stream') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.write(pkt);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/debug/screen/input') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          receivedInputs.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, screenAwake: true }));
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    let adbCalls = 0;
    const fakeAdb = {
      runRaw: async () => {
        adbCalls += 1;
        throw new Error('adb subprocess must not be spawned when cached port is provided');
      },
    } as unknown as AdbClient;

    try {
      const client = new UsbAgentClient(fakeAdb, 'SYNTHETIC0000001', port);
      const ac = new AbortController();
      const packets = await new Promise<unknown[]>((resolve, reject) => {
        const out: unknown[] = [];
        void client
          .openScreenStream({
            signal: ac.signal,
            onPacket: (p) => {
              out.push(p);
              ac.abort();
              resolve(out);
            },
          })
          .catch(reject);
      });

      expect(packets).toHaveLength(1);
      expect(packets[0]).toMatchObject({
        dirtyX: 10,
        dirtyY: 20,
        dirtyW: 2,
        dirtyH: 2,
        screenAwake: true,
        isKeyframe: true,
        brightness: 128,
      });

      const inputRes = await client.sendScreenInput({
        action: 'tap',
        x: 420,
        y: 140,
      });
      expect(inputRes).toEqual({ ok: true, screenAwake: true });
      expect(receivedInputs).toEqual([{ action: 'tap', x: 420, y: 140 }]);

      expect(adbCalls).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('将物理半尺寸 BGRA 预览旋正放大，保留四角位置和通道顺序', () => {
    const raw = Buffer.alloc(936 * 280);
    raw.set([1, 2, 3, 0], 0);
    raw.set([4, 5, 6, 0], 139 * 4);
    raw.set([7, 8, 9, 0], 467 * 140 * 4);
    raw.set([10, 11, 12, 0], raw.length - 4);
    const extra = raw.length - 15;
    const payload = Buffer.concat([Buffer.from([0xf0]), Buffer.alloc(Math.floor(extra / 255), 255),
      Buffer.from([extra % 255]), raw]);
    const header = Buffer.alloc(20);
    header.write('YDS2');
    header.writeUInt16LE(936, 8);
    header.writeUInt16LE(280, 10);
    header[12] = 7;
    header.writeUInt32LE(payload.length, 16);
    const parser = new Yds2StreamParser();
    const packets: ScreenStreamPacket[] = [];
    parser.push(header, p => packets.push(p));
    parser.push(payload, p => packets.push(p));
    expect(packets).toHaveLength(1);
    expect(packets[0]!.pixelFormat).toBe('preview-bgra');
    const preview = packets[0]!.pixels!;
    expect(preview.byteLength).toBe(140 * 468 * 4);
    const rgba = new Uint8Array(936 * 280 * 4);
    expandMotionPreview(preview, new Uint32Array(rgba.buffer));
    const pixel = (x: number, y: number) => Array.from(rgba.subarray((y * 936 + x) * 4, (y * 936 + x + 1) * 4));
    expect(pixel(0, 0)).toEqual([9, 8, 7, 255]);
    expect(pixel(1, 1)).toEqual(pixel(0, 0));
    expect(pixel(935, 0)).toEqual([3, 2, 1, 255]);
    expect(pixel(0, 279)).toEqual([12, 11, 10, 255]);
    expect(pixel(935, 279)).toEqual([6, 5, 4, 255]);
    header.writeUInt16LE(935, 8);
    expect(() => parser.push(header, () => {})).toThrow('预览标记');
  });

  it('decodes YDS2 LZ4 dirty-rectangle stream packets across arbitrary TCP chunk boundaries', () => {
    // Hand-craft a valid LZ4 raw block for 4 pixels (16 bytes): 1 RGBA literal (4B) + RLE match (offset=4, len=12 -> token=(4<<4)|(12-4)=0x48)
    const lz4Payload = Buffer.from([
      0x48, // literal len = 4, match len = 8 + 4 = 12
      0xaa,
      0xbb,
      0xcc,
      0xff, // 4 literal bytes
      0x04,
      0x00, // match offset = 4 (LE)
    ]);

    const decoded = decompressLz4Block(lz4Payload, 16);
    expect(Array.from(decoded)).toEqual([
      0xaa, 0xbb, 0xcc, 0xff,
      0xaa, 0xbb, 0xcc, 0xff,
      0xaa, 0xbb, 0xcc, 0xff,
      0xaa, 0xbb, 0xcc, 0xff,
    ]);

    // Build two YDS2 packets: a 2×2 dirty patch + a 0×0 heartbeat
    const pkt1 = Buffer.alloc(20 + lz4Payload.length);
    pkt1.write('YDS2', 0, 'ascii');
    pkt1.writeUInt16LE(120, 4); // dirtyX
    pkt1.writeUInt16LE(45, 6); // dirtyY
    pkt1.writeUInt16LE(2, 8); // dirtyW
    pkt1.writeUInt16LE(2, 10); // dirtyH
    pkt1.writeUInt8(0x01, 12); // screenAwake=true, keyframe=false
    pkt1.writeUInt8(200, 13); // brightness
    pkt1.writeUInt16LE(42, 14); // 4.2 ms
    pkt1.writeUInt32LE(lz4Payload.length, 16);
    lz4Payload.copy(pkt1, 20);

    const pkt2 = Buffer.alloc(20);
    pkt2.write('YDS2', 0, 'ascii');
    pkt2.writeUInt8(0x00, 12); // screenAwake=false heartbeat

    const combined = Buffer.concat([pkt1, pkt2]);
    const parser = new Yds2StreamParser();
    const received: unknown[] = [];

    // Feed byte-by-byte / fragmented chunks to verify incremental framing
    parser.push(combined.subarray(0, 7), (p) => received.push(p));
    expect(received).toHaveLength(0);
    parser.push(combined.subarray(7, 23), (p) => received.push(p));
    expect(received).toHaveLength(0);
    parser.push(combined.subarray(23), (p) => received.push(p));

    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({
      dirtyX: 120,
      dirtyY: 45,
      dirtyW: 2,
      dirtyH: 2,
      screenAwake: true,
      brightness: 200,
      isKeyframe: false,
      pixelFormat: 'rgba',
      deviceEncodeMs: 4.2,
      compressedBytes: lz4Payload.length,
    });
    expect(received[1]).toMatchObject({
      dirtyW: 0,
      dirtyH: 0,
      screenAwake: false,
      pixels: null,
    });
  });
});
