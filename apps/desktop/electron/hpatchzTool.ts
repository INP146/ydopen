import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const HDIFFPATCH_VERSION = '5.1.3';
export const HDIFFPATCH_TARBALL_URL =
  'https://github.com/sisong/HDiffPatch/archive/refs/tags/v5.1.3.tar.gz';
export const HDIFFPATCH_TARBALL_SHA256 =
  '435c46447e7a1ace0327b67da2ec50a06e7f02d19960a182b493ff2e3f91c2b0';

export const HPATCHZ_BIN_NAME =
  process.platform === 'win32' ? 'ydopen-hpatchz.exe' : 'ydopen-hpatchz';

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const resp = await fetch(url, { redirect: 'follow' });
  if (!resp.ok) {
    throw new Error(`下载失败（HTTP ${resp.status}）：${url}`);
  }
  const arrayBuffer = await resp.arrayBuffer();
  const tmpPath = `${destPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, Buffer.from(arrayBuffer));
  fs.renameSync(tmpPath, destPath);
}

/**
 * Downloads, verifies, and compiles host `ydopen-hpatchz` from pinned HDiffPatch source.
 * Uses only system zlib (`-lz`) and pthreads, with zero extra third-party dependencies.
 */
export async function ensureHpatchzBinary(options: {
  cacheDir: string;
  forceRebuild?: boolean;
}): Promise<string> {
  const cacheDir = path.resolve(options.cacheDir);
  fs.mkdirSync(cacheDir, { recursive: true });

  const outBin = path.join(cacheDir, HPATCHZ_BIN_NAME);
  if (!options.forceRebuild && fs.existsSync(outBin)) {
    return outBin;
  }

  const tarballPath = path.join(cacheDir, `HDiffPatch-${HDIFFPATCH_VERSION}.tar.gz`);
  let needDownload = true;
  if (fs.existsSync(tarballPath)) {
    const existingSha = await sha256File(tarballPath);
    if (existingSha === HDIFFPATCH_TARBALL_SHA256) {
      needDownload = false;
    } else {
      fs.rmSync(tarballPath, { force: true });
    }
  }

  if (needDownload) {
    await downloadFile(HDIFFPATCH_TARBALL_URL, tarballPath);
    const actualSha = await sha256File(tarballPath);
    if (actualSha !== HDIFFPATCH_TARBALL_SHA256) {
      fs.rmSync(tarballPath, { force: true });
      throw new Error(
        `HDiffPatch 源码包 SHA-256 校验不匹配（期望 ${HDIFFPATCH_TARBALL_SHA256}，实际 ${actualSha}）`,
      );
    }
  }

  const srcDir = path.join(cacheDir, `HDiffPatch-${HDIFFPATCH_VERSION}`);
  if (!fs.existsSync(path.join(srcDir, 'Makefile'))) {
    await execFileAsync('tar', ['-xzf', tarballPath, '-C', cacheDir]);
  }

  const makeArgs = [
    '-C',
    srcDir,
    'hpatchz',
    'DIR_DIFF=1',
    'MT=1',
    'LDEF=0',
    'ZLIB=2',
    'LZMA=0',
    'ZSTD=0',
    'MD5=0',
    'XXH=0',
    'VCD=0',
    'BSD=0',
    'BZIP2=0',
  ];
  await execFileAsync('make', ['-C', srcDir, 'clean']).catch(() => undefined);
  await execFileAsync('make', makeArgs, { timeout: 120_000 });

  const builtBin = path.join(srcDir, process.platform === 'win32' ? 'hpatchz.exe' : 'hpatchz');
  if (!fs.existsSync(builtBin)) {
    throw new Error(`编译 HDiffPatch 后未找到产物：${builtBin}`);
  }

  const tmpBin = `${outBin}.tmp.${process.pid}`;
  fs.copyFileSync(builtBin, tmpBin);
  if (process.platform !== 'win32') {
    fs.chmodSync(tmpBin, 0o755);
  }
  fs.renameSync(tmpBin, outBin);
  return outBin;
}

/**
 * Resolves the bundled host `ydopen-hpatchz` executable.
 * Checks packaged `process.resourcesPath/hpatchz` first, then `apps/desktop/resources/hpatchz`.
 */
export function resolveHpatchzBinary(customPath?: string): string {
  const candidates: string[] = [];
  if (customPath) {
    candidates.push(path.resolve(customPath));
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'hpatchz', HPATCHZ_BIN_NAME));
  }
  // Works from both `apps/desktop/electron` (tsx) and `apps/desktop/out/main` (electron-vite).
  candidates.push(path.resolve(import.meta.dirname, '..', 'resources', 'hpatchz', HPATCHZ_BIN_NAME));
  candidates.push(
    path.resolve(import.meta.dirname, '..', '..', 'resources', 'hpatchz', HPATCHZ_BIN_NAME),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  throw new Error(
    `未找到主机侧差分合成工具 ${HPATCHZ_BIN_NAME}；请先运行 npm run build:hpatchz（或 npm run build:assets）。`,
  );
}

/**
 * Runs `ydopen-hpatchz -f -C-all <oldFile> <diffFile> <newFile>` with full CRC32 checksum verification.
 */
export async function applyHdiffPatch(params: {
  oldFilePath: string;
  diffFilePath: string;
  outFilePath: string;
  hpatchzPath?: string;
  timeoutMs?: number;
}): Promise<{ stdout: string; stderr: string }> {
  const bin = resolveHpatchzBinary(params.hpatchzPath);
  fs.mkdirSync(path.dirname(params.outFilePath), { recursive: true });
  const { stdout, stderr } = await execFileAsync(
    bin,
    ['-f', '-C-all', params.oldFilePath, params.diffFilePath, params.outFilePath],
    {
      timeout: params.timeoutMs ?? 10 * 60 * 1000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  return { stdout, stderr };
}
