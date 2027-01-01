import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  LocalOtaPackage,
  OtaDownloadProgressEvent,
  OtaPackageOffer,
  OtaPackageOfferSummary,
} from '../shared/ipc.js';
import { inspectYdimgPackage } from './ydimgParser.js';

const MAX_PACKAGE_BYTES = 4 * 1024 ** 3;
const FREE_SPACE_MARGIN_BYTES = 64 * 1024 ** 2;
const MAX_REDIRECTS = 5;
const PROGRESS_INTERVAL_MS = 200;

/** 重试也无法恢复的错误（地址、协议或内容不符），立即中止。 */
class FatalDownloadError extends Error {}

export interface DownloadOtaPackageParams {
  offer: OtaPackageOffer;
  /** 用户在界面上确认过的域名，必须与包地址一致。 */
  confirmedHost: string;
  destDir: string;
  signal?: AbortSignal;
  onProgress?: (event: OtaDownloadProgressEvent) => void;
  fetchImpl?: typeof fetch;
  /** 连续多少次尝试没有收到任何新数据后放弃。 */
  maxStalledAttempts?: number;
  idleTimeoutMs?: number;
  retryDelayMs?: number;
}

function parsePackageUrl(raw: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw new FatalDownloadError('更新包地址格式无效');
  }
  if (url.protocol !== 'https:') {
    throw new FatalDownloadError('更新包地址不是 HTTPS，已拒绝下载');
  }
  if (url.username || url.password) {
    throw new FatalDownloadError('更新包地址包含登录凭据，已拒绝下载');
  }
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost) !== 0 || !bareHost.includes('.') || bareHost.endsWith('.localhost')) {
    throw new FatalDownloadError('更新包地址不是公网域名，已拒绝下载');
  }
  return url;
}

/**
 * 校验设备返回的更新信息，并给出下载前供用户确认的摘要。
 * 原厂 `ota_mgr` 会跳过 TLS 校验，因此这里的每个字段都按不可信输入处理。
 */
export function summarizeOtaPackageOffer(offer: OtaPackageOffer): OtaPackageOfferSummary {
  const url = parsePackageUrl(offer.url);
  if (!/^\d+\.\d+\.\d+$/.test(offer.targetVersion)) {
    throw new Error('更新信息中的目标版本号格式无效');
  }
  if (!/^[0-9a-f]{32}$/i.test(offer.md5)) {
    throw new Error('更新信息中的 MD5 格式无效');
  }
  if (
    !Number.isSafeInteger(offer.sizeBytes) ||
    offer.sizeBytes <= 0 ||
    offer.sizeBytes > MAX_PACKAGE_BYTES
  ) {
    throw new Error('更新信息中的包大小无效');
  }
  return {
    targetVersion: offer.targetVersion,
    releaseNotes: offer.releaseNotes?.trim() || null,
    host: url.host,
    sizeBytes: offer.sizeBytes,
  };
}

async function computeFileMd5(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = crypto.createHash('md5');
  for await (const chunk of fs.createReadStream(filePath, { signal })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

function fileSizeOrZero(filePath: string): number {
  return fs.statSync(filePath, { throwIfNoEntry: false })?.size ?? 0;
}

/** 错误信息只带状态码或错误码，不带包地址。 */
function describeNetworkError(err: unknown): string {
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  if (typeof cause?.code === 'string') {
    return cause.code;
  }
  return err instanceof Error ? err.message : String(err);
}

function isTlsError(err: unknown): boolean {
  return /CERT|TLS|SSL|SIGNATURE|ISSUER/.test(describeNetworkError(err));
}

async function requestFrom(
  offset: number,
  startUrl: URL,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<Response> {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const res = await fetchImpl(url, {
      redirect: 'manual',
      signal,
      headers: { 'accept-encoding': 'identity', range: `bytes=${offset}-` },
    });
    if (![301, 302, 303, 307, 308].includes(res.status)) {
      return res;
    }
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (!location) {
      throw new FatalDownloadError('下载服务器返回了无效的重定向');
    }
    url = parsePackageUrl(location, url);
    if (url.host !== startUrl.host) {
      throw new FatalDownloadError(`下载被重定向到未经确认的域名 ${url.host}，已中止`);
    }
  }
  throw new FatalDownloadError('下载重定向次数过多，已中止');
}

/** 返回响应体应写入的起始偏移：`206` 接着写，`200` 表示服务器不支持续传，从头写。 */
function resolveWriteOffset(res: Response, offset: number, totalBytes: number): number {
  const encoding = res.headers.get('content-encoding');
  if (encoding && encoding !== 'identity') {
    throw new FatalDownloadError('下载服务器返回了压缩编码的内容，无法核对');
  }
  if (res.status === 206) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
    if (!m || Number(m[1]) !== offset || Number(m[3]) !== totalBytes) {
      throw new FatalDownloadError('服务器上的文件大小或分段位置与更新信息不一致');
    }
    return offset;
  }
  if (res.status === 200) {
    const length = res.headers.get('content-length');
    if (length !== null && Number(length) !== totalBytes) {
      throw new FatalDownloadError('服务器上的文件大小与更新信息不一致');
    }
    return 0;
  }
  const message = `下载服务器返回 HTTP ${res.status}`;
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    throw new Error(message);
  }
  throw new FatalDownloadError(message);
}

async function fetchIntoPartFile(params: {
  url: URL;
  partPath: string;
  totalBytes: number;
  fetchImpl: typeof fetch;
  idleTimeoutMs: number;
  signal?: AbortSignal;
  onBytes: (receivedBytes: number) => void;
}): Promise<void> {
  const idle = new AbortController();
  const signal = params.signal ? AbortSignal.any([params.signal, idle.signal]) : idle.signal;
  const armIdleTimer = (): NodeJS.Timeout =>
    setTimeout(() => idle.abort(new Error('下载长时间没有收到数据')), params.idleTimeoutMs);
  let timer = armIdleTimer();
  let handle: fs.promises.FileHandle | undefined;
  let body: Response['body'] | undefined;
  try {
    const offset = fileSizeOrZero(params.partPath);
    const res = await requestFrom(offset, params.url, params.fetchImpl, signal);
    body = res.body;
    let position = resolveWriteOffset(res, offset, params.totalBytes);
    if (!body) {
      throw new Error('下载服务器没有返回内容');
    }
    handle = await fs.promises.open(params.partPath, offset > 0 ? 'r+' : 'w');
    await handle.truncate(position);
    for await (const chunk of body) {
      clearTimeout(timer);
      timer = armIdleTimer();
      if (position + chunk.byteLength > params.totalBytes) {
        throw new FatalDownloadError('服务器返回的数据超过更新信息中的大小');
      }
      let written = 0;
      while (written < chunk.byteLength) {
        const { bytesWritten } = await handle.write(
          chunk,
          written,
          chunk.byteLength - written,
          position,
        );
        written += bytesWritten;
        position += bytesWritten;
      }
      params.onBytes(position);
    }
    await handle.sync();
  } catch (err) {
    await body?.cancel().catch(() => undefined);
    if (idle.signal.aborted && !params.signal?.aborted) {
      throw idle.signal.reason;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    await handle?.close();
  }
}

function waitBeforeRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const activeDownloads = new Set<string>();

const PACKAGE_FILE_PATTERN = /^(\d+\.\d+\.\d+)-[0-9a-f]{32}\.img(\.part)?$/;

/** 界面每几秒刷新一次快照，包头只在文件变化后重新读取。 */
const headerCache = new Map<string, { stamp: string; info: Pick<LocalOtaPackage, 'baseVersion' | 'state'> }>();

function readPackageHeader(
  filePath: string,
  targetVersion: string,
  stat: fs.Stats,
): Pick<LocalOtaPackage, 'baseVersion' | 'state'> {
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  const cached = headerCache.get(filePath);
  if (cached?.stamp === stamp) {
    return cached.info;
  }
  let info: Pick<LocalOtaPackage, 'baseVersion' | 'state'> = { baseVersion: null, state: 'invalid' };
  try {
    const pkg = inspectYdimgPackage(filePath);
    if (pkg.targetVersion === targetVersion) {
      info = { baseVersion: pkg.baseVersion, state: 'ready' };
    }
  } catch {
    // 保留为 invalid，让用户能在界面上看到并删除
  }
  headerCache.set(filePath, { stamp, info });
  return info;
}

/** 列出 `destDir` 中由 `downloadOtaPackage` 写入的更新包，最新的在前。 */
export function listLocalOtaPackages(destDir: string): LocalOtaPackage[] {
  if (!fs.existsSync(destDir)) {
    return [];
  }
  const packages: LocalOtaPackage[] = [];
  for (const fileName of fs.readdirSync(destDir)) {
    const m = PACKAGE_FILE_PATTERN.exec(fileName);
    if (!m) continue;
    const filePath = path.join(destDir, fileName);
    // 下载完成时 .part 会被改名，读取途中消失属正常
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const targetVersion = m[1]!;
    packages.push({
      fileName,
      filePath,
      targetVersion,
      ...(m[2]
        ? { baseVersion: null, state: 'partial' as const }
        : readPackageHeader(filePath, targetVersion, stat)),
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
    });
  }
  return packages.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export async function deleteLocalOtaPackage(destDir: string, fileName: string): Promise<void> {
  if (!PACKAGE_FILE_PATTERN.test(fileName)) {
    throw new Error('不是可删除的更新包文件');
  }
  const filePath = path.join(destDir, fileName);
  if (activeDownloads.has(filePath.replace(/\.part$/, ''))) {
    throw new Error('该更新包正在下载中，请先取消下载');
  }
  await fs.promises.rm(filePath, { force: true });
  headerCache.delete(filePath);
}

/**
 * 把设备当次查询到的官方更新包下载到 `destDir`，返回核对过的本地路径。
 *
 * 断点续传以 `<版本>-<MD5>.img.part` 为准，中断或取消时保留；只有大小、MD5 与包头版本
 * 全部一致才改名为 `.img`。MD5 与地址同源，只证明下载完整，安全性由后续 `auditOtaPackageChain` 判定。
 */
export async function downloadOtaPackage(params: DownloadOtaPackageParams): Promise<string> {
  const { offer, signal } = params;
  const summary = summarizeOtaPackageOffer(offer);
  if (params.confirmedHost !== summary.host) {
    throw new Error('更新包域名与用户确认的域名不一致，已拒绝下载');
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('当前环境关闭了 TLS 证书校验（NODE_TLS_REJECT_UNAUTHORIZED=0），已拒绝下载');
  }

  const url = parsePackageUrl(offer.url);
  const md5 = offer.md5.toLowerCase();
  const totalBytes = offer.sizeBytes;
  const finalPath = path.join(params.destDir, `${offer.targetVersion}-${md5}.img`);
  const partPath = `${finalPath}.part`;
  const maxStalled = params.maxStalledAttempts ?? 4;

  let lastEmit = 0;
  const emit = (phase: OtaDownloadProgressEvent['phase'], receivedBytes: number): void => {
    const now = Date.now();
    if (phase === 'downloading' && receivedBytes < totalBytes && now - lastEmit < PROGRESS_INTERVAL_MS) {
      return;
    }
    lastEmit = now;
    params.onProgress?.({ phase, receivedBytes, totalBytes });
  };

  if (activeDownloads.has(finalPath)) {
    throw new Error('该更新包正在下载中');
  }
  activeDownloads.add(finalPath);
  try {
    signal?.throwIfAborted();
    await fs.promises.mkdir(params.destDir, { recursive: true });

    if (fs.existsSync(finalPath)) {
      emit('verifying', totalBytes);
      if (fileSizeOrZero(finalPath) === totalBytes && (await computeFileMd5(finalPath, signal)) === md5) {
        emit('completed', totalBytes);
        return finalPath;
      }
      await fs.promises.rm(finalPath);
    }

    if (fileSizeOrZero(partPath) > totalBytes) {
      await fs.promises.rm(partPath);
    }
    const { bavail, bsize } = await fs.promises.statfs(params.destDir);
    if (bavail * bsize < totalBytes - fileSizeOrZero(partPath) + FREE_SPACE_MARGIN_BYTES) {
      throw new Error('电脑磁盘空间不足，无法下载更新包');
    }

    let stalled = 0;
    while (fileSizeOrZero(partPath) < totalBytes) {
      const before = fileSizeOrZero(partPath);
      let failure: unknown = new Error('连接提前结束');
      try {
        await fetchIntoPartFile({
          url,
          partPath,
          totalBytes,
          fetchImpl: params.fetchImpl ?? fetch,
          idleTimeoutMs: params.idleTimeoutMs ?? 30_000,
          signal,
          onBytes: (received) => emit('downloading', received),
        });
      } catch (err) {
        signal?.throwIfAborted();
        if (err instanceof FatalDownloadError) {
          throw err;
        }
        if (isTlsError(err)) {
          throw new Error(`下载服务器证书校验失败（${describeNetworkError(err)}），已中止`);
        }
        failure = err;
      }
      const after = fileSizeOrZero(partPath);
      if (after >= totalBytes) {
        break;
      }
      stalled = after > before ? 0 : stalled + 1;
      if (stalled >= maxStalled) {
        throw new Error(`更新包下载失败：${describeNetworkError(failure)}（已保留进度，可重试续传）`);
      }
      await waitBeforeRetry((params.retryDelayMs ?? 1_000) * 2 ** stalled, signal);
    }

    emit('verifying', totalBytes);
    if ((await computeFileMd5(partPath, signal)) !== md5) {
      await fs.promises.rm(partPath);
      throw new Error('更新包 MD5 与更新信息不一致，已删除下载内容');
    }
    let packageVersion: string;
    try {
      packageVersion = inspectYdimgPackage(partPath).targetVersion;
    } catch (err) {
      await fs.promises.rm(partPath);
      throw err;
    }
    if (packageVersion !== offer.targetVersion) {
      await fs.promises.rm(partPath);
      throw new Error(
        `更新包实际版本 ${packageVersion} 与更新信息 ${offer.targetVersion} 不一致，已删除下载内容`,
      );
    }
    await fs.promises.rename(partPath, finalPath);
    emit('completed', totalBytes);
    return finalPath;
  } finally {
    activeDownloads.delete(finalPath);
  }
}
