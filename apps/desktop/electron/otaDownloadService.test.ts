import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OtaDownloadProgressEvent, OtaPackageOffer } from '../shared/ipc.js';
import { DesktopBackend } from './desktopBackend.js';
import { resolveYdopenPaths } from './paths.js';
import {
  deleteLocalOtaPackage,
  downloadOtaPackage,
  listLocalOtaPackages,
  summarizeOtaPackageOffer,
} from './otaDownloadService.js';
import {
  encodeYdimgPackedVersion,
  YDIMG_HDR_MAGIC,
  YDIMG_HDR_SIZE,
  YDIMG_HEAD_MAGIC,
  YDIMG_HEAD_SIZE,
} from './ydimgParser.js';

const HOST = 'ota.example.test';
const PACKAGE_URL = `https://${HOST}/synthetic/package.img`;

/** 只有包头和空分区表的最小合成 `ydimg`，尾部填充用于测试分段。 */
function buildPackage(targetVersion = '4.61.1', padding = 300_000): Buffer {
  const size = YDIMG_HEAD_SIZE + YDIMG_HDR_SIZE + padding;
  const buf = Buffer.alloc(size);
  for (let i = YDIMG_HEAD_SIZE + YDIMG_HDR_SIZE; i < size; i += 1) {
    buf[i] = (i * 31) & 0xff;
  }
  buf.write(YDIMG_HEAD_MAGIC, 4, 'ascii');
  buf.writeBigUInt64LE(BigInt(size), 0x08);
  encodeYdimgPackedVersion(targetVersion).copy(buf, 0x10);
  encodeYdimgPackedVersion('4.61.0').copy(buf, 0x14);
  buf.writeBigUInt64LE(BigInt(YDIMG_HEAD_SIZE), 0x18);
  buf.write(YDIMG_HDR_MAGIC, YDIMG_HEAD_SIZE, 'ascii');
  buf.writeUInt32LE(YDIMG_HEAD_SIZE + YDIMG_HDR_SIZE, YDIMG_HEAD_SIZE + 0x10);
  return buf;
}

function offerFor(pkg: Buffer, overrides: Partial<OtaPackageOffer> = {}): OtaPackageOffer {
  return {
    targetVersion: '4.61.1',
    url: PACKAGE_URL,
    sizeBytes: pkg.length,
    md5: crypto.createHash('md5').update(pkg).digest('hex'),
    ...overrides,
  };
}

function sendRange(req: http.IncomingMessage, res: http.ServerResponse, pkg: Buffer, end = pkg.length): void {
  const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
  res.writeHead(206, {
    'content-range': `bytes ${start}-${pkg.length - 1}/${pkg.length}`,
    'content-length': pkg.length - start,
  });
  if (end === pkg.length) {
    res.end(pkg.subarray(start));
  } else {
    res.write(pkg.subarray(start, end), () => setTimeout(() => res.destroy(), 20));
  }
}

describe('otaDownloadService', () => {
  let destDir: string;
  let server: http.Server;
  let handler: http.RequestListener;
  let ranges: Array<string | undefined>;

  /** 被测代码只接受 HTTPS 域名，这里在传输层把它转到本地模拟服务器。 */
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    expect(url.protocol).toBe('https:');
    const { port } = server.address() as AddressInfo;
    return fetch(`http://127.0.0.1:${port}${url.pathname}`, init);
  };
  const download = (
    offer: OtaPackageOffer,
    extra: Partial<Parameters<typeof downloadOtaPackage>[0]> = {},
  ): Promise<string> =>
    downloadOtaPackage({
      offer,
      confirmedHost: HOST,
      destDir,
      fetchImpl,
      retryDelayMs: 1,
      maxStalledAttempts: 2,
      ...extra,
    });

  beforeEach(async () => {
    destDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-ota-dl-test-'));
    ranges = [];
    server = http.createServer((req, res) => {
      ranges.push(req.headers.range);
      handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(destDir, { recursive: true, force: true });
  });

  it('downloads, verifies and reuses an already verified package', async () => {
    const pkg = buildPackage();
    handler = (req, res) => sendRange(req, res, pkg);
    const events: OtaDownloadProgressEvent[] = [];
    const file = await download(offerFor(pkg), { onProgress: (e) => events.push(e) });
    expect(fs.readFileSync(file).equals(pkg)).toBe(true);
    expect(fs.readdirSync(destDir)).toEqual([path.basename(file)]);
    expect(events.at(-1)).toEqual({
      phase: 'completed',
      receivedBytes: pkg.length,
      totalBytes: pkg.length,
    });

    expect(await download(offerFor(pkg))).toBe(file);
    expect(ranges).toHaveLength(1);

    fs.writeFileSync(file, 'corrupted');
    expect(await download(offerFor(pkg))).toBe(file);
    expect(fs.readFileSync(file).equals(pkg)).toBe(true);
  });

  it('resumes from the received offset after the connection drops', async () => {
    const pkg = buildPackage();
    handler = (req, res) => sendRange(req, res, pkg, ranges.length === 1 ? 100_000 : pkg.length);
    const file = await download(offerFor(pkg));
    expect(fs.readFileSync(file).equals(pkg)).toBe(true);
    expect(ranges).toEqual(['bytes=0-', 'bytes=100000-']);
  });

  it('restarts from zero when the server ignores Range', async () => {
    const pkg = buildPackage();
    const offer = offerFor(pkg);
    fs.writeFileSync(path.join(destDir, `4.61.1-${offer.md5}.img.part`), Buffer.alloc(5_000, 0xee));
    handler = (_req, res) => res.writeHead(200, { 'content-length': pkg.length }).end(pkg);
    expect(fs.readFileSync(await download(offer)).equals(pkg)).toBe(true);
    expect(ranges).toEqual(['bytes=5000-']);
  });

  it('keeps the partial file on cancel and resumes later', async () => {
    const pkg = buildPackage();
    const controller = new AbortController();
    handler = (req, res) => {
      if (ranges.length > 1) {
        sendRange(req, res, pkg);
        return;
      }
      res.writeHead(206, { 'content-range': `bytes 0-${pkg.length - 1}/${pkg.length}` });
      res.write(pkg.subarray(0, 50_000));
    };
    await expect(
      download(offerFor(pkg), {
        signal: controller.signal,
        onProgress: () => controller.abort(new Error('已取消')),
      }),
    ).rejects.toThrow('已取消');
    const [part] = fs.readdirSync(destDir);
    expect(part).toMatch(/\.img\.part$/);
    const kept = fs.statSync(path.join(destDir, part!)).size;
    expect(kept).toBeGreaterThan(0);

    expect(fs.readFileSync(await download(offerFor(pkg))).equals(pkg)).toBe(true);
    expect(ranges[1]).toBe(`bytes=${kept}-`);
  });

  it('gives up on a silent server and rejects concurrent downloads of the same package', async () => {
    const pkg = buildPackage();
    handler = () => undefined;
    const first = download(offerFor(pkg), { idleTimeoutMs: 40 });
    await expect(download(offerFor(pkg))).rejects.toThrow('正在下载中');
    await expect(first).rejects.toThrow('长时间没有收到数据');
    expect(ranges).toHaveLength(2);
  });

  it('deletes content whose MD5, format or version does not match', async () => {
    const pkg = buildPackage();
    handler = (req, res) => sendRange(req, res, pkg);
    await expect(download(offerFor(pkg, { md5: '0'.repeat(32) }))).rejects.toThrow('MD5');
    await expect(download(offerFor(pkg, { targetVersion: '4.61.2' }))).rejects.toThrow('实际版本');
    const junk = Buffer.alloc(pkg.length, 0x41);
    handler = (req, res) => sendRange(req, res, junk);
    await expect(download(offerFor(junk))).rejects.toThrow();
    expect(fs.readdirSync(destDir)).toEqual([]);
  });

  it('rejects size mismatch and oversized bodies without retrying', async () => {
    const pkg = buildPackage();
    handler = (req, res) => sendRange(req, res, pkg);
    await expect(download(offerFor(pkg, { sizeBytes: pkg.length - 1 }))).rejects.toThrow('不一致');
    handler = (_req, res) => {
      res.writeHead(200);
      res.end(Buffer.concat([pkg, Buffer.alloc(10)]));
    };
    await expect(download(offerFor(pkg))).rejects.toThrow('超过');
    expect(ranges).toHaveLength(2);
  });

  it('follows same-host redirects but refuses downgrade and other hosts', async () => {
    const pkg = buildPackage();
    let location = '/moved.img';
    handler = (req, res) =>
      req.url === '/moved.img'
        ? sendRange(req, res, pkg)
        : void res.writeHead(302, { location }).end();
    await download(offerFor(pkg));
    fs.rmSync(destDir, { recursive: true });
    location = `http://${HOST}/moved.img`;
    await expect(download(offerFor(pkg))).rejects.toThrow('不是 HTTPS');
    location = 'https://other.example.test/moved.img';
    await expect(download(offerFor(pkg))).rejects.toThrow('未经确认的域名 other.example.test');
  });

  it('retries server errors, stops on client errors and never leaks the address', async () => {
    const pkg = buildPackage();
    handler = (_req, res) => void res.writeHead(503).end();
    const err = await download(offerFor(pkg)).catch((e: Error) => e);
    expect(String(err)).toContain('HTTP 503');
    expect(String(err)).not.toContain('synthetic');
    expect(ranges).toHaveLength(2);
    handler = (_req, res) => void res.writeHead(404).end();
    await expect(download(offerFor(pkg))).rejects.toThrow('HTTP 404');
    expect(ranges).toHaveLength(3);
  });

  it('aborts immediately on certificate errors', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
    });
    await expect(
      download(offerFor(buildPackage()), { fetchImpl: failing as unknown as typeof fetch }),
    ).rejects.toThrow('证书校验失败');
    expect(failing).toHaveBeenCalledTimes(1);

    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    await expect(download(offerFor(buildPackage()))).rejects.toThrow('关闭了 TLS 证书校验');
  });

  it('validates untrusted offers and the confirmed host', async () => {
    const offer = offerFor(buildPackage());
    expect(summarizeOtaPackageOffer(offer)).toEqual({
      targetVersion: '4.61.1',
      releaseNotes: null,
      host: HOST,
      sizeBytes: offer.sizeBytes,
    });
    for (const url of [
      `http://${HOST}/a.img`,
      `https://user:pw@${HOST}/a.img`,
      'https://127.0.0.1/a.img',
      'https://[::1]/a.img',
      'https://localhost/a.img',
      'not a url',
    ]) {
      expect(() => summarizeOtaPackageOffer({ ...offer, url })).toThrow();
    }
    expect(() => summarizeOtaPackageOffer({ ...offer, targetVersion: '../../x' })).toThrow('版本号');
    expect(() => summarizeOtaPackageOffer({ ...offer, md5: 'x' })).toThrow('MD5');
    for (const sizeBytes of [0, -1, 1.5, Number.NaN, 2 ** 40]) {
      expect(() => summarizeOtaPackageOffer({ ...offer, sizeBytes })).toThrow('大小');
    }
    await expect(download(offer, { confirmedHost: 'else.example.test' })).rejects.toThrow('域名');
    expect(ranges).toHaveLength(0);
  });

  it('always runs the offline audit on downloaded packages', async () => {
    const pkg = buildPackage();
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(new Uint8Array(pkg), {
          status: 206,
          headers: { 'content-range': `bytes 0-${pkg.length - 1}/${pkg.length}` },
        }),
    );
    const paths = resolveYdopenPaths({ homeDirOverride: path.join(destDir, 'home') });
    const backend = new DesktopBackend(paths);
    const answers = [null, offerFor(pkg)];
    Object.assign(backend, {
      requireAgentSession: async () => ({
        agentClient: { checkOtaUpdate: async () => answers.shift() },
      }),
    });
    expect(await backend.checkOtaUpdate()).toBeNull();
    await expect(backend.downloadOtaUpdate({ confirmedHost: HOST })).rejects.toThrow('先从词典笔查询');

    const summary = await backend.checkOtaUpdate();
    expect(JSON.stringify(summary)).not.toContain('https://');
    await expect(
      backend.downloadOtaUpdate({ confirmedHost: 'else.example.test' }),
    ).rejects.toThrow('域名');
    const { packagePath, report } = await backend.downloadOtaUpdate({
      confirmedHost: summary!.host,
    });
    expect(path.dirname(packagePath)).toBe(paths.otaPackagesDir);
    expect(listLocalOtaPackages(paths.otaPackagesDir).map((p) => p.filePath)).toEqual([packagePath]);
    // MD5 正确但缺少系统镜像的包仍必须被安全审计拦下。
    expect(report.targetVersion).toBe('4.61.1');
    expect(report.ok).toBe(false);
  });
});

describe('本地更新包列表', () => {
  let dir: string;
  const md5 = 'a'.repeat(32);
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-ota-list-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('区分可用、未下完与损坏的包，并忽略其他文件', () => {
    expect(listLocalOtaPackages(path.join(dir, 'missing'))).toEqual([]);
    fs.writeFileSync(path.join(dir, `4.61.1-${md5}.img`), buildPackage('4.61.1', 10));
    fs.writeFileSync(path.join(dir, `4.61.2-${md5}.img.part`), 'partial');
    fs.writeFileSync(path.join(dir, `4.61.3-${md5}.img`), buildPackage('4.61.1', 10));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const byVersion = Object.fromEntries(
      listLocalOtaPackages(dir).map((p) => [p.targetVersion, [p.state, p.baseVersion]]),
    );
    expect(byVersion).toEqual({
      '4.61.1': ['ready', '4.61.0'],
      '4.61.2': ['partial', null],
      '4.61.3': ['invalid', null],
    });
  });

  it('文件变化后重新读取包头', () => {
    const file = path.join(dir, `4.61.1-${md5}.img`);
    fs.writeFileSync(file, 'broken');
    expect(listLocalOtaPackages(dir)[0]?.state).toBe('invalid');
    fs.writeFileSync(file, buildPackage('4.61.1', 10));
    expect(listLocalOtaPackages(dir)[0]?.state).toBe('ready');
  });

  it('只删除目录内符合命名的更新包', async () => {
    const name = `4.61.1-${md5}.img`;
    const other = path.join(dir, 'notes.txt');
    fs.writeFileSync(path.join(dir, name), 'x');
    fs.writeFileSync(other, 'x');
    await expect(deleteLocalOtaPackage(dir, 'notes.txt')).rejects.toThrow('不是可删除');
    await expect(deleteLocalOtaPackage(path.join(dir, 'sub'), `../${name}`)).rejects.toThrow('不是可删除');
    await deleteLocalOtaPackage(dir, name);
    expect(fs.readdirSync(dir)).toEqual(['notes.txt']);
  });
});
