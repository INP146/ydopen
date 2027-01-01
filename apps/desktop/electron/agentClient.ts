import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type {
  AdbAuthorizedKeysSnapshot,
  AgentRunningFrom,
  ClearableDeviceLogSource,
  DeviceDirectoryListing,
  DeviceLogReadRequest,
  DeviceLogReadResult,
  MiniappGuardControlAction,
  MiniappGuardSummary,
  ScreenInputRequest,
  ScreenInputResponse,
  ScreenStreamPacket,
  SshAuthorizedKeyEntry,
  SshControlAction,
  SshServiceSummary,
  UsbControlRequest,
  UsbServiceSummary,
  OtaPackageOffer,
} from '../shared/ipc.js';
import type { AdbClient } from './adbClient.js';

export const AGENT_REMOTE_PORT = 19461;

const YDS2_HEADER_BYTES = 20;

/** Dedicated low-latency HTTP keep-alive agent for touch/key input (`TCP_NODELAY`), isolated from Undici `fetch`. */
const SCREEN_INPUT_HTTP_AGENT = new http.Agent({
  keepAlive: true,
  maxSockets: 2,
  keepAliveMsecs: 15_000,
});

/**
 * Pure TypeScript raw LZ4 block decompressor matching `lz4_flex::block::compress_into`.
 * Uses native TypedArray `set` and `copyWithin` for sub-millisecond 936×280 RGBA decoding.
 */
export function decompressLz4Block(src: Uint8Array, expectedOutputBytes: number): Uint8Array<ArrayBuffer> {
  const dst = new Uint8Array(expectedOutputBytes);
  let s = 0;
  let d = 0;
  const srcLen = src.length;

  while (s < srcLen) {
    const token = src[s++]!;
    let litLen = token >>> 4;
    if (litLen === 15) {
      while (true) {
        if (s >= srcLen) {
          throw new Error('LZ4 块损坏：literal 长度越界');
        }
        const extra = src[s++]!;
        litLen += extra;
        if (extra !== 255) break;
      }
    }

    if (s + litLen > srcLen || d + litLen > expectedOutputBytes) {
      throw new Error('LZ4 块损坏：literal 数据越界');
    }
    if (litLen > 0) {
      dst.set(src.subarray(s, s + litLen), d);
      s += litLen;
      d += litLen;
    }

    if (s >= srcLen) {
      break;
    }

    if (s + 2 > srcLen) {
      throw new Error('LZ4 块损坏：缺少 match offset');
    }
    const offset = src[s]! | (src[s + 1]! << 8);
    s += 2;
    if (offset <= 0 || offset > d) {
      throw new Error(`LZ4 块损坏：无效回溯偏移 ${offset} (pos=${d})`);
    }

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      while (true) {
        if (s >= srcLen) {
          throw new Error('LZ4 块损坏：match 长度越界');
        }
        const extra = src[s++]!;
        matchLen += extra;
        if (extra !== 255) break;
      }
    }

    if (d + matchLen > expectedOutputBytes) {
      throw new Error('LZ4 块损坏：match 输出越界');
    }

    const matchSrc = d - offset;
    if (offset >= matchLen) {
      dst.copyWithin(d, matchSrc, matchSrc + matchLen);
      d += matchLen;
    } else if (offset === 4) {
      // Fast path for solid 4-byte RGBA pixel runs across UI backgrounds
      const c0 = dst[matchSrc]!;
      const c1 = dst[matchSrc + 1]!;
      const c2 = dst[matchSrc + 2]!;
      const c3 = dst[matchSrc + 3]!;
      const end = d + matchLen;
      while (d + 4 <= end) {
        dst[d] = c0;
        dst[d + 1] = c1;
        dst[d + 2] = c2;
        dst[d + 3] = c3;
        d += 4;
      }
      while (d < end) {
        dst[d] = dst[d - 4]!;
        d += 1;
      }
    } else {
      for (let i = 0; i < matchLen; i += 1) {
        dst[d] = dst[d - offset]!;
        d += 1;
      }
    }
  }

  if (d !== expectedOutputBytes) {
    throw new Error(`LZ4 解压长度不匹配：得到 ${d} 字节，期望 ${expectedOutputBytes} 字节`);
  }
  return dst;
}

/**
 * Incremental framing parser for `YDS2` binary screen stream packets.
 */
export class Yds2StreamParser {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer, onPacket: (packet: ScreenStreamPacket) => void): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);

    while (this.buf.length >= YDS2_HEADER_BYTES) {
      if (
        this.buf[0] !== 0x59 || // 'Y'
        this.buf[1] !== 0x44 || // 'D'
        this.buf[2] !== 0x53 || // 'S'
        this.buf[3] !== 0x32    // '2'
      ) {
        throw new Error('实时同屏流协议头校验失败（非 YDS2 帧）');
      }

      const dirtyX = this.buf.readUInt16LE(4);
      const dirtyY = this.buf.readUInt16LE(6);
      const dirtyW = this.buf.readUInt16LE(8);
      const dirtyH = this.buf.readUInt16LE(10);
      const flags = this.buf.readUInt8(12);
      const brightness = this.buf.readUInt8(13);
      const encodeTenthsMs = this.buf.readUInt16LE(14);
      const payloadLen = this.buf.readUInt32LE(16);

      const preview = (flags & 0x04) !== 0;
      if (dirtyX + dirtyW > 936 || dirtyY + dirtyH > 280 || payloadLen > 2 * 1024 * 1024 ||
          (preview && (dirtyW !== 936 || dirtyH !== 280 || !(flags & 2) || !payloadLen))) {
        throw new Error('实时同屏帧尺寸或预览标记无效');
      }
      const totalPacketBytes = YDS2_HEADER_BYTES + payloadLen;
      if (this.buf.length < totalPacketBytes) {
        break;
      }

      let pixels: ScreenStreamPacket['pixels'] = null;
      if (dirtyW > 0 && dirtyH > 0 && payloadLen > 0) {
        const compressedSlice = this.buf.subarray(YDS2_HEADER_BYTES, totalPacketBytes);
        // 预览保持物理尺寸跨 IPC，避免在主进程放大后再复制整屏。
        pixels = decompressLz4Block(compressedSlice, dirtyW * dirtyH * (preview ? 1 : 4));
      }

      this.buf =
        this.buf.length === totalPacketBytes
          ? Buffer.alloc(0)
          : Buffer.from(this.buf.subarray(totalPacketBytes));

      onPacket({
        dirtyX,
        dirtyY,
        dirtyW,
        dirtyH,
        screenAwake: (flags & 0x01) !== 0,
        brightness,
        isKeyframe: (flags & 0x02) !== 0,
        deviceEncodeMs: encodeTenthsMs / 10,
        compressedBytes: payloadLen,
        pixelFormat: preview ? 'preview-bgra' : 'rgba',
        pixels,
      });
    }
  }
}

export interface AgentHealth {
  ok: boolean;
  service: string;
  version: string;
  protocolEpoch?: number;
  runningFrom?: AgentRunningFrom;
  recipeId?: string | null;
  recipeRev?: number | null;
  pid: number;
  uptimeSec: number;
}

export interface AgentSlotMiscEntry {
  priority: number;
  successfulBoot: number;
  triesRemaining: number;
}

export interface AgentAbMiscState {
  slotA: AgentSlotMiscEntry;
  slotB: AgentSlotMiscEntry;
  lastBoot: number | null;
  crcValid: boolean;
}

export interface AgentSystemStatus {
  hardwareModel: string;
  osVersion: string;
  activeSlot: string;
  activeRootDev: string;
  inactiveSlot: string;
  inactiveRootDev?: string;
  activeSlotHardened?: boolean;
  inactiveSlotHardened?: boolean | null;
  inactiveSlotRecipeId?: string | null;
  inactiveSlotRecipeRev?: number | null;
  abState: AgentAbMiscState;
  memory: { totalKb: number; availableKb: number };
  userdisk: { totalBytes: number; freeBytes: number };
  cpu?: { usagePercent: number | null; cores: number };
  loadAvg?: { one: number; five: number; fifteen: number } | null;
  wifiIps: string[];
  otaDisabled: boolean;
}

export type AgentSshStatus = Omit<SshServiceSummary, 'enabled' | 'active'> & {
  enabled?: boolean;
  active?: boolean;
};

export type AgentRawUsbStatus = Omit<
  UsbServiceSummary,
  'adbEnabled' | 'adbActive' | 'usbAttached'
> & {
  adbEnabled?: boolean;
  adbActive?: boolean;
  usbAttached?: boolean;
};

export function normalizeAgentSshStatus(raw: AgentSshStatus): SshServiceSummary {
  const enabled = raw.enabled ?? raw.autostart;
  const active = raw.active ?? raw.running;
  return {
    enabled,
    active,
    autostart: enabled,
    running: raw.running,
    reconciling: raw.reconciling ?? active !== raw.running,
    pid: raw.pid,
    port: raw.port,
    hostKeyFingerprint: raw.hostKeyFingerprint,
    hostKeyPublic: raw.hostKeyPublic ?? null,
    authorizedKeysCount: raw.authorizedKeysCount,
    wifiIps: raw.wifiIps ?? [],
    lastError: raw.lastError ?? null,
  };
}

export function normalizeAgentUsbStatus(raw: AgentRawUsbStatus): UsbServiceSummary {
  const adbEnabled = raw.adbEnabled ?? raw.adbAutostart;
  const adbActive = raw.adbActive ?? (raw.adbRunning || raw.adbEnabledInConfig);
  return {
    adbEnabled,
    adbActive,
    adbAutostart: adbEnabled,
    adbRunning: raw.adbRunning,
    adbEnabledInConfig: raw.adbEnabledInConfig,
    usbAttached: raw.usbAttached ?? true,
    adbReconciling: raw.adbReconciling ?? false,
    adbKeysCount: raw.adbKeysCount ?? 0,
    lastError: raw.lastError ?? null,
  };
}

export interface AgentInstalledApp {
  appId: string;
  appName: string;
  version: string;
  supportUninstall?: boolean;
  isSystemApp?: boolean;
}

export function parseAdbForwardList(
  output: string,
  serial: string,
  remotePort = AGENT_REMOTE_PORT,
): number | null {
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [lineSerial, localSpec, remoteSpec] = line.split(/\s+/);
    if (lineSerial === serial && remoteSpec === `tcp:${remotePort}` && localSpec?.startsWith('tcp:')) {
      const port = Number.parseInt(localSpec.slice('tcp:'.length), 10);
      if (Number.isFinite(port) && port > 0) {
        return port;
      }
    }
  }
  return null;
}

export class UsbAgentClient {
  private readonly adb: AdbClient | null;
  private readonly serial: string;
  private cachedLocalPort: number | null;

  constructor(adb: AdbClient | null, serial: string, preResolvedLocalPort?: number | null) {
    this.adb = adb;
    this.serial = serial;
    this.cachedLocalPort =
      preResolvedLocalPort && Number.isFinite(preResolvedLocalPort) && preResolvedLocalPort > 0
        ? preResolvedLocalPort
        : null;
  }

  /**
   * Creates an Agent client bound directly to an existing local forwarded loopback port
   * (e.g. an OpenSSH `-L 127.0.0.1:<localPort>:127.0.0.1:19461` tunnel) without ADB.
   */
  static forLocalPort(localPort: number, deviceId = 'wireless'): UsbAgentClient {
    if (!Number.isFinite(localPort) || localPort <= 0) {
      throw new Error(`无效的本地隧道端口：${localPort}`);
    }
    return new UsbAgentClient(null, deviceId, localPort);
  }

  async ensureForwardedPort(): Promise<number> {
    if (this.cachedLocalPort) {
      return this.cachedLocalPort;
    }
    if (!this.adb) {
      throw new Error('无线隧道未就绪或已断开，请重新建立无线连接。');
    }
    const { stdout: listOut } = await this.adb.runRaw(['forward', '--list'], 5_000);
    const existing = parseAdbForwardList(listOut, this.serial, AGENT_REMOTE_PORT);
    if (existing) {
      this.cachedLocalPort = existing;
      return existing;
    }
    const { stdout } = await this.adb.runRaw(
      ['-s', this.serial, 'forward', 'tcp:0', `tcp:${AGENT_REMOTE_PORT}`],
      8_000,
    );
    const allocated = Number.parseInt(stdout.trim(), 10);
    if (!Number.isFinite(allocated) || allocated <= 0) {
      throw new Error(`adb forward 未返回有效本地端口：${stdout.trim()}`);
    }
    this.cachedLocalPort = allocated;
    return allocated;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    pathname: string,
    body?: unknown,
    timeoutMs = 8_000,
  ): Promise<T> {
    const localPort = await this.ensureForwardedPort();
    const res = await fetch(`http://127.0.0.1:${localPort}${pathname}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`Agent 返回非 JSON 响应（HTTP ${res.status}）：${text.slice(0, 120)}`);
    }
    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new Error(errMsg);
    }
    return parsed as T;
  }

  getHealth(): Promise<AgentHealth> {
    return this.requestJson<AgentHealth>('GET', '/health');
  }

  getSystemStatus(): Promise<AgentSystemStatus> {
    return this.requestJson<AgentSystemStatus>('GET', '/system/status');
  }

  async getSshStatus(): Promise<SshServiceSummary> {
    const raw = await this.requestJson<AgentSshStatus>('GET', '/services/ssh');
    return normalizeAgentSshStatus(raw);
  }

  async controlSsh(
    action: SshControlAction,
    enabled?: boolean,
  ): Promise<SshServiceSummary> {
    const raw = await this.requestJson<AgentSshStatus>('POST', '/services/ssh', {
      action,
      enabled,
      autostart: enabled,
    });
    return normalizeAgentSshStatus(raw);
  }

  listSshKeys(): Promise<{ keys: SshAuthorizedKeyEntry[] }> {
    return this.requestJson<{ keys: SshAuthorizedKeyEntry[] }>('GET', '/services/ssh/keys');
  }

  addSshKey(publicKey: string): Promise<{ keys: SshAuthorizedKeyEntry[] }> {
    return this.requestJson<{ keys: SshAuthorizedKeyEntry[] }>('POST', '/services/ssh/keys', {
      action: 'add',
      publicKey,
    });
  }

  removeSshKey(keyId: string): Promise<{ keys: SshAuthorizedKeyEntry[] }> {
    return this.requestJson<{ keys: SshAuthorizedKeyEntry[] }>('POST', '/services/ssh/keys', {
      action: 'remove',
      keyId,
    });
  }

  async getUsbStatus(): Promise<UsbServiceSummary> {
    const raw = await this.requestJson<AgentRawUsbStatus>('GET', '/services/usb');
    return normalizeAgentUsbStatus(raw);
  }

  async controlUsb(req: UsbControlRequest): Promise<UsbServiceSummary> {
    const raw = await this.requestJson<AgentRawUsbStatus>('POST', '/services/usb', req);
    return normalizeAgentUsbStatus(raw);
  }

  listAdbKeys(): Promise<AdbAuthorizedKeysSnapshot> {
    return this.requestJson<AdbAuthorizedKeysSnapshot>('GET', '/services/usb/keys');
  }

  addAdbKey(key: string): Promise<AdbAuthorizedKeysSnapshot> {
    return this.requestJson<AdbAuthorizedKeysSnapshot>('POST', '/services/usb/keys', {
      action: 'add',
      key,
    });
  }

  removeAdbKey(key: string): Promise<AdbAuthorizedKeysSnapshot> {
    return this.requestJson<AdbAuthorizedKeysSnapshot>('POST', '/services/usb/keys', {
      action: 'remove',
      key,
    });
  }

  getMiniappGuardStatus(): Promise<MiniappGuardSummary> {
    return this.requestJson<MiniappGuardSummary>('GET', '/services/miniapp-guard');
  }

  controlMiniappGuard(action: MiniappGuardControlAction): Promise<MiniappGuardSummary> {
    return this.requestJson<MiniappGuardSummary>('POST', '/services/miniapp-guard', {
      action,
    });
  }

  listApps(): Promise<{ apps: AgentInstalledApp[] }> {
    return this.requestJson<{ apps: AgentInstalledApp[] }>('GET', '/apps');
  }

  controlSlot(action: 'confirm' | 'rollback'): Promise<{ ok: boolean; action: string; abState: AgentAbMiscState }> {
    return this.requestJson('POST', '/system/slot', { action });
  }

  async installMiniappAmr(
    amrBytes: Buffer,
    appId: string,
    launch = true,
  ): Promise<{ apps: AgentInstalledApp[] }> {
    const localPort = await this.ensureForwardedPort();
    const res = await fetch(
      `http://127.0.0.1:${localPort}/apps/install?appId=${encodeURIComponent(appId)}&launch=${launch ? '1' : '0'}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(amrBytes),
        signal: AbortSignal.timeout(25_000),
      },
    );
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as { apps?: AgentInstalledApp[]; error?: string }) : {};
    if (!res.ok) {
      throw new Error(parsed.error || `HTTP ${res.status}`);
    }
    return { apps: parsed.apps ?? [] };
  }

  launchMiniapp(appId: string): Promise<{ ok: boolean }> {
    return this.requestJson('POST', `/apps/launch?appId=${encodeURIComponent(appId)}`);
  }

  uninstallMiniapp(appId: string): Promise<{ apps: AgentInstalledApp[] }> {
    return this.requestJson('POST', `/apps/uninstall?appId=${encodeURIComponent(appId)}`);
  }

  rebootDevice(): Promise<{ ok: boolean }> {
    return this.requestJson<{ ok: boolean }>('POST', '/system/reboot');
  }

  async captureScreenshotPng(): Promise<Buffer> {
    const localPort = await this.ensureForwardedPort();
    const res = await fetch(`http://127.0.0.1:${localPort}/debug/screenshot`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
    });
    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(buf.toString('utf8')) as { error?: string };
        if (parsed.error) errMsg = parsed.error;
      } catch {
        // non-JSON error body
      }
      throw new Error(errMsg);
    }
    return buf;
  }

  async openScreenStream(options: {
    signal: AbortSignal;
    onPacket: (packet: ScreenStreamPacket) => void;
  }): Promise<void> {
    const localPort = await this.ensureForwardedPort();
    return new Promise<void>((resolve, reject) => {
      if (options.signal.aborted) {
        resolve();
        return;
      }

      let settled = false;
      const finishOk = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const finishErr = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: localPort,
          path: '/debug/screen/stream?quality=adaptive',
          method: 'GET',
          headers: { Connection: 'close' },
          agent: false,
        },
        (res) => {
          if (res.statusCode !== 200) {
            const errChunks: Buffer[] = [];
            res.on('data', (c: Buffer) => errChunks.push(c));
            res.on('end', () => {
              let msg = `HTTP ${res.statusCode ?? 0}`;
              try {
                const parsed = JSON.parse(Buffer.concat(errChunks).toString('utf8')) as {
                  error?: string;
                };
                if (parsed.error) msg = parsed.error;
              } catch {
                // ignore
              }
              finishErr(new Error(msg));
            });
            return;
          }

          const parser = new Yds2StreamParser();
          res.on('data', (chunk: Buffer) => {
            if (options.signal.aborted) return;
            try {
              parser.push(chunk, options.onPacket);
            } catch (err) {
              req.destroy();
              finishErr(err instanceof Error ? err : new Error(String(err)));
            }
          });
          res.on('end', () => {
            if (options.signal.aborted) {
              finishOk();
            } else {
              finishErr(new Error('词典笔同屏推流连接已断开'));
            }
          });
          res.on('error', (err) => {
            if (options.signal.aborted) {
              finishOk();
            } else {
              finishErr(err);
            }
          });
        },
      );

      req.on('socket', (socket) => {
        socket.setNoDelay(true);
      });

      const onAbort = () => {
        req.destroy();
        finishOk();
      };
      options.signal.addEventListener('abort', onAbort, { once: true });

      req.on('error', (err) => {
        options.signal.removeEventListener('abort', onAbort);
        if (options.signal.aborted) {
          finishOk();
        } else {
          finishErr(err);
        }
      });

      req.end();
    });
  }

  async sendScreenInput(reqBody: ScreenInputRequest): Promise<ScreenInputResponse> {
    const localPort = await this.ensureForwardedPort();
    const payload = Buffer.from(JSON.stringify(reqBody), 'utf8');

    return new Promise<ScreenInputResponse>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: localPort,
          path: '/debug/screen/input',
          method: 'POST',
          agent: SCREEN_INPUT_HTTP_AGENT,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length),
          },
          timeout: 4_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: Partial<ScreenInputResponse> & { error?: string } = {};
            try {
              parsed = text ? (JSON.parse(text) as typeof parsed) : {};
            } catch {
              // ignore
            }
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(parsed.error || `HTTP ${res.statusCode ?? 0}`));
              return;
            }
            resolve({
              ok: Boolean(parsed.ok ?? true),
              screenAwake: Boolean(parsed.screenAwake ?? true),
            });
          });
        },
      );

      req.on('socket', (socket) => {
        socket.setNoDelay(true);
      });
      req.on('timeout', () => {
        req.destroy(new Error('发送触控事件超时'));
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  /** 由笔端临时拉起原厂 `ota_mgr` 查询更新，笔端自身最长约 45 秒。 */
  async checkOtaUpdate(): Promise<OtaPackageOffer | null> {
    const res = await this.requestJson<{ offer: OtaPackageOffer | null }>(
      'POST',
      '/ota/check',
      undefined,
      60_000,
    );
    return res.offer;
  }

  readDeviceLog(req: DeviceLogReadRequest): Promise<DeviceLogReadResult> {
    const qs = new URLSearchParams({ source: req.source });
    if (req.fileName) {
      qs.set('file', req.fileName);
    }
    if (req.maxBytes !== undefined) {
      qs.set('maxBytes', String(req.maxBytes));
    }
    return this.requestJson<DeviceLogReadResult>('GET', `/debug/logs?${qs.toString()}`);
  }

  clearDeviceLog(source: ClearableDeviceLogSource): Promise<DeviceLogReadResult> {
    return this.requestJson<DeviceLogReadResult>('POST', '/debug/logs/clear', { source });
  }

  listDirectory(dirPath = '/userdisk', fullFs = false): Promise<DeviceDirectoryListing> {
    const encodedPath = encodeURIComponent(dirPath);
    return this.requestJson<DeviceDirectoryListing>(
      'GET',
      `/files/list?path=${encodedPath}&fullFs=${fullFs ? '1' : '0'}`,
    );
  }

  createDirectory(dirPath: string, fullFs = false): Promise<{ ok: boolean; path: string }> {
    return this.requestJson('POST', '/files/mkdir', { path: dirPath, fullFs });
  }

  renamePath(
    fromPath: string,
    toPath: string,
    fullFs = false,
  ): Promise<{ ok: boolean; path: string }> {
    return this.requestJson('POST', '/files/rename', { fromPath, toPath, fullFs });
  }

  deletePath(targetPath: string, fullFs = false): Promise<{ ok: boolean; path: string }> {
    return this.requestJson('POST', '/files/delete', { path: targetPath, fullFs });
  }

  async uploadFileStream(
    localFilePath: string,
    remoteFilePath: string,
    fullFs = false,
  ): Promise<{ ok: boolean; path: string; bytesWritten?: number }> {
    const stat = await fs.promises.stat(localFilePath);
    const localPort = await this.ensureForwardedPort();
    const url = `http://127.0.0.1:${localPort}/files/upload?path=${encodeURIComponent(remoteFilePath)}&fullFs=${fullFs ? '1' : '0'}`;

    const fileStream = fs.createReadStream(localFilePath);
    const webStream = Readable.toWeb(fileStream) as unknown as ReadableStream;
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(stat.size),
      },
      body: webStream,
      duplex: 'half',
      signal: AbortSignal.timeout(600_000),
    };
    const res = await fetch(url, init);
    const text = await res.text();
    const parsed = text
      ? (JSON.parse(text) as { ok?: boolean; path?: string; bytesWritten?: number; error?: string })
      : {};
    if (!res.ok) {
      throw new Error(parsed.error || `上传失败：HTTP ${res.status}`);
    }
    return {
      ok: true,
      path: parsed.path ?? remoteFilePath,
      bytesWritten: parsed.bytesWritten ?? stat.size,
    };
  }

  async downloadFileStream(
    remoteFilePath: string,
    localDestPath: string,
    fullFs = false,
  ): Promise<number> {
    const localPort = await this.ensureForwardedPort();
    const url = `http://127.0.0.1:${localPort}/files/download?path=${encodeURIComponent(remoteFilePath)}&fullFs=${fullFs ? '1' : '0'}`;
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(600_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let errMsg = `下载失败：HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed.error) errMsg = parsed.error;
      } catch {
        // non-JSON
      }
      throw new Error(errMsg);
    }

    await fs.promises.mkdir(path.dirname(localDestPath), { recursive: true });
    const tmpLocal = `${localDestPath}.ydopen-dl-${process.pid}-${Date.now()}.part`;
    try {
      if (res.body) {
        const nodeStream = Readable.fromWeb(res.body as unknown as NodeWebReadableStream);
        await pipeline(nodeStream, fs.createWriteStream(tmpLocal));
      } else {
        const bytes = Buffer.from(await res.arrayBuffer());
        await fs.promises.writeFile(tmpLocal, bytes);
      }
      const stat = await fs.promises.stat(tmpLocal);
      await fs.promises.rename(tmpLocal, localDestPath);
      return stat.size;
    } catch (err) {
      await fs.promises.rm(tmpLocal, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}
