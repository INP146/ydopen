import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import type { AdbToolStatus, PathsSummary } from '../shared/ipc.js';
import lockData from './platformTools.lock.json' with { type: 'json' };

const execFileAsync = promisify(execFile);

type SupportedPlatform = 'darwin' | 'linux' | 'win32';

const SUPPORTED_ARCH: Record<SupportedPlatform, ReadonlySet<string>> = {
  darwin: new Set(['arm64', 'x64']),
  linux: new Set(['x64']),
  win32: new Set(['x64']),
};

export function adbExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'adb.exe' : 'adb';
}

export function buildAdbEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  adbDir?: string,
): NodeJS.ProcessEnv {
  const env = { ...baseEnv };
  if (env.ADB_LIBUSB === undefined && platform === 'darwin') {
    env.ADB_LIBUSB = '1';
  }
  if (adbDir) {
    const resolvedAdbDir = path.resolve(adbDir);
    if (!env.ANDROID_USER_HOME) {
      env.ANDROID_USER_HOME = resolvedAdbDir;
    }
    const vendorKeyPath = path.join(resolvedAdbDir, 'adbkey');
    if (!env.ADB_VENDOR_KEYS && fs.existsSync(vendorKeyPath)) {
      env.ADB_VENDOR_KEYS = vendorKeyPath;
    }
  }
  return env;
}

export interface HostAdbKeyPair {
  privateKeyPath: string;
  publicKeyPath: string;
  publicKeyLine: string;
}

/**
 * Ensures `$YDOPEN_HOME/adb/adbkey` + `adbkey.pub` exist using the bundled `adb keygen`
 * without touching the user's global `~/.android/` directory.
 */
export async function ensureHostAdbPublicKey(
  adbPath: string,
  adbDir: string,
): Promise<HostAdbKeyPair> {
  const resolvedAdbDir = path.resolve(adbDir);
  await fs.promises.mkdir(resolvedAdbDir, { recursive: true, mode: 0o700 });
  const privateKeyPath = path.join(resolvedAdbDir, 'adbkey');
  const publicKeyPath = path.join(resolvedAdbDir, 'adbkey.pub');

  if (!fs.existsSync(privateKeyPath) || !fs.existsSync(publicKeyPath)) {
    const env = buildAdbEnv(process.env, process.platform, resolvedAdbDir);
    await execFileAsync(adbPath, ['keygen', privateKeyPath], {
      env,
      timeout: 15_000,
    });
  }

  const rawPub = await fs.promises.readFile(publicKeyPath, 'utf8');
  const publicKeyLine = rawPub
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!publicKeyLine) {
    throw new Error(`生成的 ADB 公钥文件为空：${publicKeyPath}`);
  }
  return { privateKeyPath, publicKeyPath, publicKeyLine };
}

export function resolveAdbBinaryPath(paths: PathsSummary, customAdbPath?: string | null): string {
  if (customAdbPath && customAdbPath.trim()) {
    return path.resolve(customAdbPath.trim());
  }
  return path.join(paths.platformToolsDir, adbExecutableName());
}

export function validatePlatformToolsZipEntryPath(entryName: string): string {
  if (!entryName || entryName.includes('\\') || entryName.includes(':')) {
    throw new Error(`工具压缩包包含非法路径字符：${entryName}`);
  }
  if (entryName.startsWith('/')) {
    throw new Error(`工具压缩包包含绝对路径：${entryName}`);
  }
  const parts = entryName.split('/').filter((segment) => segment.length > 0);
  if (parts.length === 0 || parts[0] !== 'platform-tools' || parts.includes('..') || parts.includes('.')) {
    throw new Error(`工具压缩包路径越界：${entryName}`);
  }
  return parts.join('/');
}

async function runAdbVersion(adbPath: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync(adbPath, ['version'], {
    env,
    timeout: 8_000,
  });
  const firstLine = stdout.split(/\r?\n/)[0]?.trim() || 'Android Debug Bridge';
  return firstLine;
}

export async function checkAdbToolStatus(
  paths: PathsSummary,
  customAdbPath?: string | null,
): Promise<AdbToolStatus> {
  const adbPath = resolveAdbBinaryPath(paths, customAdbPath);
  const env = buildAdbEnv();
  const libusb = env.ADB_LIBUSB === '1';

  try {
    await fs.promises.access(adbPath, fs.constants.X_OK);
    const version = await runAdbVersion(adbPath, env);
    return { ready: true, adbPath, version, libusb };
  } catch (err) {
    return {
      ready: false,
      adbPath,
      version: null,
      libusb,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function downloadFileWithRetry(url: string, destFile: string, retries = 3): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok || !response.body) {
        throw new Error(`下载失败（HTTP ${response.status}）`);
      }
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(destFile);
      for await (const chunk of response.body) {
        const buf = Buffer.from(chunk);
        hash.update(buf);
        if (!out.write(buf)) {
          await new Promise<void>((resolve) => out.once('drain', resolve));
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
      return hash.digest('hex');
    } catch (err) {
      lastError = err;
      if (attempt === retries) {
        break;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function extractPlatformToolsZip(zipPath: string, extractRootDir: string): Promise<void> {
  const zipfile = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zf) => {
      if (err || !zf) reject(err ?? new Error('无法打开压缩包'));
      else resolve(zf);
    });
  });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    zipfile.on('error', fail);
    zipfile.on('end', () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });

    zipfile.on('entry', (entry: yauzl.Entry) => {
      (async () => {
        const safeRel = validatePlatformToolsZipEntryPath(entry.fileName);
        const destPath = path.join(extractRootDir, ...safeRel.split('/'));
        const isDir = entry.fileName.endsWith('/');
        const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
        const isSymlink = (unixMode & 0o170000) === 0o120000;

        if (isSymlink) {
          throw new Error(`工具压缩包不允许包含软链接：${entry.fileName}`);
        }

        if (isDir) {
          await fs.promises.mkdir(destPath, { recursive: true });
          zipfile.readEntry();
          return;
        }

        await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
        const readStream = await new Promise<NodeJS.ReadableStream>((res, rej) => {
          zipfile.openReadStream(entry, (err, stream) => {
            if (err || !stream) rej(err ?? new Error('无法读取压缩包条目'));
            else res(stream);
          });
        });
        await pipeline(readStream, fs.createWriteStream(destPath));
        if (process.platform !== 'win32') {
          const perms = unixMode & 0o777;
          if (perms !== 0) {
            await fs.promises.chmod(destPath, perms);
          }
        }
        zipfile.readEntry();
      })().catch(fail);
    });

    zipfile.readEntry();
  });
}

export async function provisionAdbTool(
  paths: PathsSummary,
  customAdbPath?: string | null,
): Promise<AdbToolStatus> {
  if (customAdbPath && customAdbPath.trim()) {
    const status = await checkAdbToolStatus(paths, customAdbPath);
    if (!status.ready) {
      throw new Error(`指定的自定义 ADB 不可用：${status.adbPath}`);
    }
    return status;
  }

  const platform = process.platform as SupportedPlatform;
  const arch = process.arch;
  if (!(platform in SUPPORTED_ARCH) || !SUPPORTED_ARCH[platform].has(arch)) {
    throw new Error(`自动准备 ADB 当前支持 macOS (arm64/x64)、Linux (x64)、Windows (x64)，当前环境为 ${platform}/${arch}`);
  }

  const adbPath = resolveAdbBinaryPath(paths, null);
  const propsPath = path.join(paths.platformToolsDir, 'source.properties');
  const env = buildAdbEnv();

  if (fs.existsSync(adbPath) && fs.existsSync(propsPath)) {
    const propsText = await fs.promises.readFile(propsPath, 'utf8');
    if (propsText.split(/\r?\n/).includes(`Pkg.Revision=${lockData.version}`)) {
      const existing = await checkAdbToolStatus(paths, null);
      if (existing.ready) {
        return existing;
      }
    }
  }

  const archiveInfo = lockData.archives[platform];
  const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-adb-'));
  try {
    const zipFile = path.join(scratchDir, 'platform-tools.zip');
    const actualSha256 = await downloadFileWithRetry(archiveInfo.url, zipFile);
    if (actualSha256 !== archiveInfo.sha256) {
      throw new Error(
        `Platform-Tools SHA-256 校验失败（期望 ${archiveInfo.sha256}，实际 ${actualSha256}）`,
      );
    }

    await extractPlatformToolsZip(zipFile, scratchDir);
    const extractedDir = path.join(scratchDir, 'platform-tools');
    const extractedAdb = path.join(extractedDir, adbExecutableName(platform));
    await runAdbVersion(extractedAdb, env);

    await fs.promises.mkdir(paths.toolsDir, { recursive: true });
    await fs.promises.rm(paths.platformToolsDir, { recursive: true, force: true });
    await fs.promises.cp(extractedDir, paths.platformToolsDir, { recursive: true });
  } finally {
    await fs.promises.rm(scratchDir, { recursive: true, force: true });
  }

  const finalStatus = await checkAdbToolStatus(paths, null);
  if (!finalStatus.ready) {
    throw new Error(`ADB 安装后验证失败：${finalStatus.error ?? finalStatus.adbPath}`);
  }
  return finalStatus;
}
