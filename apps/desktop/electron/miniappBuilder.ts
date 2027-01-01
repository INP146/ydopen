import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

export const QUICKJS_VERSION = '2020-07-05';
export const QUICKJS_URL = `https://bellard.org/quickjs/quickjs-${QUICKJS_VERSION}.tar.xz`;
export const QUICKJS_SHA256 = '63e9f77a4283cede6b37b75dbbe85cb57edc7dd646367650ac2901d9ef268a99';
export const DEFAULT_DEV_MINIAPP_ID = '8009000000000099';

export interface MiniappSourceBuildOptions {
  sourceDir: string;
  appId?: string;
  appName?: string;
  version?: string;
  otaVersion?: string;
  outputAmrPath?: string;
  toolsCacheDir?: string;
}

export interface MiniappSourceBuildResult {
  amrBytes: Buffer;
  outputAmrPath: string | null;
  appId: string;
  appName: string;
  version: string;
  compiledModules: string[];
  sizeBytes: number;
  sha256: string;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function qjsExeName(): string {
  return process.platform === 'win32' ? 'ydopen-qjs.exe' : 'ydopen-qjs';
}

function isWorkingQuickJsBinary(binPath: string): boolean {
  if (!fs.existsSync(binPath)) {
    return false;
  }
  try {
    const res = spawnSync(binPath, [], { timeout: 4_000, encoding: 'utf8' });
    return res.status === 2 && (res.stderr ?? '').includes('Usage:');
  } catch {
    return false;
  }
}

function resolveQuickJsHelperCPath(): string | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates: string[] = [];
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'quickjs', 'quickjs_tool.c'));
  }
  candidates.push(path.resolve(import.meta.dirname, '..', 'resources', 'quickjs', 'quickjs_tool.c'));
  candidates.push(path.resolve(import.meta.dirname, '..', '..', 'resources', 'quickjs', 'quickjs_tool.c'));
  candidates.push(path.resolve(import.meta.dirname, '..', '..', '..', 'toolchains', 'quickjs', 'quickjs_tool.c'));
  candidates.push(path.resolve(import.meta.dirname, '..', '..', '..', '..', 'toolchains', 'quickjs', 'quickjs_tool.c'));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function ensureQuickJsCompiler(options?: {
  cacheDir?: string;
  forceRebuildIfOlderThanHelper?: boolean;
}): Promise<string> {
  const exe = qjsExeName();
  const helperC = resolveQuickJsHelperCPath();
  const helperMtime = helperC && fs.existsSync(helperC) ? fs.statSync(helperC).mtimeMs : 0;

  if (!options?.forceRebuildIfOlderThanHelper) {
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const prebuiltCandidates: string[] = [];
    if (resourcesPath) {
      prebuiltCandidates.push(path.join(resourcesPath, 'quickjs', exe));
    }
    prebuiltCandidates.push(path.resolve(import.meta.dirname, '..', 'resources', 'quickjs', exe));
    prebuiltCandidates.push(path.resolve(import.meta.dirname, '..', '..', 'resources', 'quickjs', exe));
    if (options?.cacheDir) {
      prebuiltCandidates.push(path.join(path.resolve(options.cacheDir), exe));
    }
    prebuiltCandidates.push(path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'tools', exe));

    for (const candidate of prebuiltCandidates) {
      if (
        isWorkingQuickJsBinary(candidate) &&
        (!helperMtime || fs.statSync(candidate).mtimeMs >= helperMtime)
      ) {
        return candidate;
      }
    }
  }

  const toolsDir = path.resolve(
    options?.cacheDir ?? path.join(os.tmpdir(), 'ydopen-quickjs-cache'),
  );
  const compilerBin = path.join(toolsDir, exe);
  if (
    isWorkingQuickJsBinary(compilerBin) &&
    (!helperMtime || fs.statSync(compilerBin).mtimeMs >= helperMtime)
  ) {
    return compilerBin;
  }

  if (!helperC) {
    throw new Error('未找到内置 ydopen-qjs 字节码编译器或 quickjs_tool.c 源码；请先运行 npm run build:miniapp。');
  }

  fs.mkdirSync(toolsDir, { recursive: true });
  const quickJsSrcDir = path.join(toolsDir, `quickjs-${QUICKJS_VERSION}`);
  const archivePath = `${quickJsSrcDir}.tar.xz`;

  if (!fs.existsSync(archivePath)) {
    const res = await fetch(QUICKJS_URL, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) {
      throw new Error(`下载 QuickJS ${QUICKJS_VERSION} 失败：HTTP ${res.status}`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(archivePath, bytes);
  }

  const actualSha = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
  if (actualSha !== QUICKJS_SHA256) {
    throw new Error(`QuickJS 源码包 SHA-256 校验不匹配（实际 ${actualSha}）`);
  }

  if (!fs.existsSync(quickJsSrcDir)) {
    execFileSync('tar', ['-xJf', archivePath, '-C', toolsDir]);
  }

  const cc = process.env.CC || 'clang';
  execFileSync(
    cc,
    [
      '-O1',
      '-D_GNU_SOURCE',
      `-DCONFIG_VERSION="${QUICKJS_VERSION}"`,
      '-I',
      quickJsSrcDir,
      helperC,
      path.join(quickJsSrcDir, 'libregexp.c'),
      path.join(quickJsSrcDir, 'libunicode.c'),
      path.join(quickJsSrcDir, 'cutils.c'),
      '-lm',
      '-o',
      compilerBin,
    ],
    { stdio: 'pipe' },
  );

  return compilerBin;
}

function sdRoundedBox(px: number, py: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const outX = Math.max(qx, 0);
  const outY = Math.max(qy, 0);
  return Math.hypot(outX, outY) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? Math.min(1, Math.max(0, (pax * bax + pay * bay) / denom)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function smoothCoverage(signedDist: number, feather = 0.75): number {
  const t = (feather - signedDist) / (2 * feather);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

export function generateDefaultAppIconPng(): Buffer {
  // Native Youdao X8 launcher icon dimensions: 120x120 RGBA PNG with anti-aliased squircle & Y>_ glyph.
  const size = 120;
  const subOffsets = [0.25, 0.75];
  const rows: Buffer[] = [];

  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // PNG filter: None
    for (let x = 0; x < size; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (const sy of subOffsets) {
        for (const sx of subOffsets) {
          const px = x + sx;
          const py = y + sy;

          const outerDist = sdRoundedBox(px, py, 60, 60, 54, 54, 25);
          const outerAlpha = smoothCoverage(outerDist, 0.7);
          if (outerAlpha <= 0) {
            continue;
          }

          // Vertical dark-zinc navy gradient with subtle top-left radial glow
          const vGrad = py / size;
          const glow = Math.max(0, 1 - Math.hypot(px - 34, py - 26) / 76);
          let r = 13 + (1 - vGrad) * 8 + glow * 10;
          let g = 18 + (1 - vGrad) * 11 + glow * 22;
          let b = 29 + (1 - vGrad) * 16 + glow * 28;

          // Subtle inner border ring (1.6px)
          const borderRing = Math.max(0, 1 - Math.abs(outerDist + 1.4) / 1.3);
          if (borderRing > 0) {
            const sheen = 0.45 + 0.55 * (1 - vGrad);
            r += borderRing * 32 * sheen;
            g += borderRing * 62 * sheen;
            b += borderRing * 84 * sheen;
          }

          // Inner terminal card inset
          const innerDist = sdRoundedBox(px, py, 60, 62, 41, 39, 15);
          const innerCov = smoothCoverage(innerDist, 0.7);
          if (innerCov > 0) {
            r = r * (1 - innerCov * 0.45) + 9 * (innerCov * 0.45);
            g = g * (1 - innerCov * 0.45) + 13 * (innerCov * 0.45);
            b = b * (1 - innerCov * 0.45) + 21 * (innerCov * 0.45);
          }

          // Top-right emerald online status dot
          const dotDist = Math.hypot(px - 87, py - 35) - 4.4;
          const dotCov = smoothCoverage(dotDist, 0.65);
          if (dotCov > 0) {
            r = r * (1 - dotCov) + 16 * dotCov;
            g = g * (1 - dotCov) + 185 * dotCov;
            b = b * (1 - dotCov) + 129 * dotCov;
          }

          // Crisp sky-cyan "Y" monogram + emerald "_" prompt cursor
          const yDist = Math.min(
            sdSegment(px, py, 34, 38, 51, 59),
            sdSegment(px, py, 68, 38, 51, 59),
            sdSegment(px, py, 51, 58, 51, 83),
          ) - 4.8;
          const yCov = smoothCoverage(yDist, 0.65);
          if (yCov > 0) {
            const glyphMix = Math.min(1, Math.max(0, (py - 36) / 48));
            const gr = 56 * (1 - glyphMix) + 34 * glyphMix;
            const gg = 189 * (1 - glyphMix) + 211 * glyphMix;
            const gb = 248 * (1 - glyphMix) + 195 * glyphMix;
            r = r * (1 - yCov) + gr * yCov;
            g = g * (1 - yCov) + gg * yCov;
            b = b * (1 - yCov) + gb * yCov;
          }

          const cursorDist = sdSegment(px, py, 67, 81, 85, 81) - 4.0;
          const cursorCov = smoothCoverage(cursorDist, 0.65);
          if (cursorCov > 0) {
            r = r * (1 - cursorCov) + 52 * cursorCov;
            g = g * (1 - cursorCov) + 211 * cursorCov;
            b = b * (1 - cursorCov) + 153 * cursorCov;
          }

          // Premultiply for subpixel averaging
          accR += r * outerAlpha;
          accG += g * outerAlpha;
          accB += b * outerAlpha;
          accA += outerAlpha;
        }
      }

      const idx = 1 + x * 4;
      if (accA > 0) {
        const finalA = accA / 4;
        row[idx] = Math.min(255, Math.max(0, Math.round(accR / accA)));
        row[idx + 1] = Math.min(255, Math.max(0, Math.round(accG / accA)));
        row[idx + 2] = Math.min(255, Math.max(0, Math.round(accB / accA)));
        row[idx + 3] = Math.min(255, Math.max(0, Math.round(finalA * 255)));
      }
    }
    rows.push(row);
  }

  const pngChunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function buildDeterministicZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  // Fixed DOS timestamp: 2026-01-01 00:00:00
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const entryCrc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(entryCrc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(entryCrc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, compressed);
    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', '__pycache__']);
const STATIC_ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp']);

function collectProjectFiles(
  rootDir: string,
  relPrefix = '',
): { jsFiles: string[]; assetFiles: string[] } {
  const jsFiles: string[] = [];
  const assetFiles: string[] = [];

  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const sub = collectProjectFiles(fullPath, relPosix);
      jsFiles.push(...sub.jsFiles);
      assetFiles.push(...sub.assetFiles);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') && !entry.name.endsWith('.spec.js')) {
        jsFiles.push(relPosix);
      } else if (STATIC_ASSET_EXTS.has(path.extname(entry.name).toLowerCase())) {
        assetFiles.push(relPosix);
      }
    }
  }

  jsFiles.sort();
  assetFiles.sort();
  return { jsFiles, assetFiles };
}

interface RawManifestTemplate {
  appName?: string;
  appid?: string;
  appId?: string;
  version?: string;
  icon?: string;
  meta?: { otaVersion?: string };
  props?: Record<string, unknown>;
}

function readOptionalProjectManifest(projectRoot: string, jsRoot: string): RawManifestTemplate | null {
  for (const candidate of [
    path.join(projectRoot, 'miniapp.json'),
    path.join(projectRoot, 'manifest.json'),
    path.join(jsRoot, 'manifest.json'),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      try {
        return JSON.parse(fs.readFileSync(candidate, 'utf8')) as RawManifestTemplate;
      } catch (err) {
        throw new Error(
          `解析项目配置文件失败 (${candidate})：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
  return null;
}

/**
 * Compiles a Falcon / QuickJS `2020-07-05` miniapp source directory into a deterministic `.amr` archive,
 * round-trip inspecting every compiled `.js.bin` bytecode module before packaging.
 */
export async function buildMiniappAmrFromSource(
  options: MiniappSourceBuildOptions,
): Promise<MiniappSourceBuildResult> {
  const resolvedSource = path.resolve(options.sourceDir);
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isDirectory()) {
    throw new Error(`Miniapp 源码目录不存在：${resolvedSource}`);
  }

  let projectRoot = resolvedSource;
  let jsRoot = resolvedSource;
  if (fs.existsSync(path.join(resolvedSource, 'src', 'app.js'))) {
    jsRoot = path.join(resolvedSource, 'src');
  } else if (fs.existsSync(path.join(resolvedSource, 'app.js'))) {
    jsRoot = resolvedSource;
    if (path.basename(resolvedSource) === 'src') {
      projectRoot = path.dirname(resolvedSource);
    }
  } else {
    throw new Error(
      `未在目录中找到入口文件 app.js（支持 <目录>/src/app.js 或 <目录>/app.js）：${resolvedSource}`,
    );
  }

  const template = readOptionalProjectManifest(projectRoot, jsRoot);
  const appId = (
    options.appId?.trim() ||
    template?.appid?.trim() ||
    template?.appId?.trim() ||
    DEFAULT_DEV_MINIAPP_ID
  );
  if (!/^[a-zA-Z0-9_-]+$/.test(appId)) {
    throw new Error(`无效的 App ID（仅允许字母、数字、下划线或连字符）：${appId}`);
  }

  const fallbackName = path.basename(projectRoot) || 'CustomMiniapp';
  const appName = options.appName?.trim() || template?.appName?.trim() || fallbackName;
  const version = options.version?.trim() || template?.version?.trim() || '0.1.0';
  const otaVersion = options.otaVersion?.trim() || template?.meta?.otaVersion?.trim() || '4.61.0';
  const iconFileName = template?.icon?.trim() || 'app_icon.png';

  const { jsFiles, assetFiles } = collectProjectFiles(jsRoot);
  if (!jsFiles.includes('app.js')) {
    throw new Error(`源码根目录缺少 app.js：${jsRoot}`);
  }

  const qjsBin = await ensureQuickJsCompiler({ cacheDir: options.toolsCacheDir });
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ydopen-miniapp-stage-'));

  try {
    const members = new Map<string, Buffer>();
    const compiledModules: string[] = [];

    for (const relJs of jsFiles) {
      const srcFile = path.join(jsRoot, ...relJs.split('/'));
      const stageSrc = path.join(stageDir, ...relJs.split('/'));
      const relBin = `${relJs}.bin`;
      const stageBin = path.join(stageDir, ...relBin.split('/'));

      fs.mkdirSync(path.dirname(stageSrc), { recursive: true });
      fs.copyFileSync(srcFile, stageSrc);

      const compileRes = spawnSync(qjsBin, ['compile', relJs, relBin], {
        cwd: stageDir,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (compileRes.status !== 0) {
        const detail = (compileRes.stderr || compileRes.stdout || '未知语法或编译错误').trim();
        throw new Error(`QuickJS 编译失败 (${relJs})：${detail}`);
      }

      const inspectRes = spawnSync(qjsBin, ['inspect', stageBin], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      if (inspectRes.status !== 0) {
        const detail = (inspectRes.stderr || '字节码回读校验失败').trim();
        throw new Error(`QuickJS 字节码往返校验失败 (${relBin})：${detail}`);
      }

      members.set(relBin, fs.readFileSync(stageBin));
      compiledModules.push(relBin);
    }

    for (const relAsset of assetFiles) {
      const fullAsset = path.join(jsRoot, ...relAsset.split('/'));
      members.set(relAsset, fs.readFileSync(fullAsset));
    }

    if (!members.has(iconFileName)) {
      const rootIcon = path.join(projectRoot, iconFileName);
      const assetsIcon = path.join(projectRoot, 'assets', iconFileName);
      if (fs.existsSync(rootIcon) && fs.statSync(rootIcon).isFile()) {
        members.set(iconFileName, fs.readFileSync(rootIcon));
      } else if (fs.existsSync(assetsIcon) && fs.statSync(assetsIcon).isFile()) {
        members.set(iconFileName, fs.readFileSync(assetsIcon));
      } else {
        members.set(iconFileName, generateDefaultAppIconPng());
      }
    }

    const cert: Record<string, { size: number; md5: string }> = {};
    for (const name of [...members.keys()].sort()) {
      const data = members.get(name)!;
      cert[name] = {
        size: data.length,
        md5: crypto.createHash('md5').update(data).digest('hex'),
      };
    }

    const defaultProps = {
      supportUnInstall: true,
      addDesktop: {
        y02_1_platform: true,
        y18_platform: true,
        y08_platform: true,
      },
      Icons: {
        'theme-y02-1': iconFileName,
      },
    };

    const manifest = {
      appName,
      appid: appId,
      version,
      icon: iconFileName,
      quickjs: { version: '20200705', bigNum: false },
      meta: { otaVersion },
      props: template?.props ? { ...defaultProps, ...template.props } : defaultProps,
      cert,
    };
    members.set('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));

    const sortedEntries = [...members.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, data]) => ({ name, data }));

    const amrBytes = buildDeterministicZip(sortedEntries);
    const sha256 = crypto.createHash('sha256').update(amrBytes).digest('hex');

    let outputAmrPath: string | null = null;
    if (options.outputAmrPath?.trim()) {
      outputAmrPath = path.resolve(options.outputAmrPath);
      fs.mkdirSync(path.dirname(outputAmrPath), { recursive: true });
      fs.writeFileSync(outputAmrPath, amrBytes);
    }

    return {
      amrBytes,
      outputAmrPath,
      appId,
      appName,
      version,
      compiledModules,
      sizeBytes: amrBytes.length,
      sha256,
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
