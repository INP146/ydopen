import path from 'node:path';
import type {
  DeviceDirectoryListing,
  DevicePhotoItem,
  PhotoAlbumSourceId,
  PhotoAlbumSourceSummary,
} from '../shared/ipc.js';
import { normalizeRemoteDevicePath } from './fileManagerService.js';

export interface PhotoAlbumSourceDefinition {
  id: PhotoAlbumSourceId;
  label: string;
  description: string;
  rootPath: string;
  canUpload: boolean;
}

export const PHOTO_ALBUM_SOURCES: readonly PhotoAlbumSourceDefinition[] = [
  {
    id: 'pictures',
    label: '词典笔相册',
    description: '原厂「相册」应用图库（/userdisk/Pictures），导入或删除后重开相册自动同步',
    rootPath: '/userdisk/Pictures',
    canUpload: true,
  },
  {
    id: 'little-p',
    label: '小P老师拍题',
    description: '原厂「小P老师」应用留存的拍题照片原图',
    rootPath: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001707294117702/data/camera',
    canUpload: false,
  },
  {
    id: 'ai-camera',
    label: 'AI 拍照',
    description: '拍照翻译与 AI 拍照模块留存的拍摄记录',
    rootPath: '/userdisk/secondary/miniapp/data/mini_app/pkg/8001699004677776/data/camera',
    canUpload: false,
  },
  {
    id: 'failed-ocr',
    label: '扫描抓拍',
    description: '笔头扫描识别失败时自动留存的抓拍原图与裁剪图（BMP）',
    rootPath: '/userdisk/FailedOcr_autoUpload',
    canUpload: false,
  },
] as const;

export const SUPPORTED_PHOTO_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.bmp',
  '.webp',
  '.gif',
]);

const SUB_ALBUM_LABELS: Record<string, string> = {
  'little-p': '小P老师',
  scantrans: '拍照翻译',
};

export function getPhotoAlbumSource(sourceId: PhotoAlbumSourceId): PhotoAlbumSourceDefinition {
  const found = PHOTO_ALBUM_SOURCES.find((s) => s.id === sourceId);
  if (!found) {
    throw new Error(`未知的相册分类：${String(sourceId)}`);
  }
  return found;
}

export function isSupportedPhotoFileName(fileName: string): boolean {
  const ext = path.posix.extname(fileName.trim()).toLowerCase();
  return SUPPORTED_PHOTO_EXTENSIONS.has(ext);
}

export function guessImageMimeType(filePath: string): string {
  const ext = path.posix.extname(filePath.trim()).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.bmp':
      return 'image/bmp';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'application/octet-stream';
  }
}

export function resolveSubAlbumLabel(
  sourceId: PhotoAlbumSourceId,
  subAlbum: string | null,
): string | null {
  if (!subAlbum) return null;
  if (sourceId === 'ai-camera') {
    const top = subAlbum.split('/')[0] ?? subAlbum;
    return SUB_ALBUM_LABELS[top] ?? subAlbum;
  }
  return subAlbum;
}

/**
 * 从常见原厂拍照文件名中提取本地拍摄时间（毫秒）。
 * 支持：
 * - IMG_20260922_210934_401_1_xxx.JPG
 * - result_2026_09_17_19_38_13_1.bmp
 */
export function parsePhotoTimestampFromName(fileName: string): number | null {
  const imgMatch = fileName.match(
    /(?:^|_)(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:_(\d{1,3}))?/,
  );
  if (imgMatch) {
    const year = Number(imgMatch[1]);
    const month = Number(imgMatch[2]);
    const day = Number(imgMatch[3]);
    const hour = Number(imgMatch[4]);
    const minute = Number(imgMatch[5]);
    const second = Number(imgMatch[6]);
    const ms = imgMatch[7] ? Number(imgMatch[7].padEnd(3, '0').slice(0, 3)) : 0;
    return buildValidatedLocalMs(year, month, day, hour, minute, second, ms);
  }

  const ocrMatch = fileName.match(
    /(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})/,
  );
  if (ocrMatch) {
    return buildValidatedLocalMs(
      Number(ocrMatch[1]),
      Number(ocrMatch[2]),
      Number(ocrMatch[3]),
      Number(ocrMatch[4]),
      Number(ocrMatch[5]),
      Number(ocrMatch[6]),
      0,
    );
  }

  return null;
}

function buildValidatedLocalMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
): number | null {
  if (
    year < 2000 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const dt = new Date(year, month - 1, day, hour, minute, second, ms);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt.getTime();
}

export function matchPhotoAlbumSourceByPath(
  remotePath: string,
): PhotoAlbumSourceDefinition | null {
  const norm = normalizeRemoteDevicePath(remotePath, { fullFs: false });
  for (const source of PHOTO_ALBUM_SOURCES) {
    if (norm.startsWith(`${source.rootPath}/`)) {
      return source;
    }
  }
  return null;
}

/**
 * 严格校验相册操作目标路径：必须位于任一已声明相册根目录下，且为受支持的图片文件。
 */
export function assertAllowedPhotoRemotePath(
  rawPath: string,
  options?: { forDestructive?: boolean },
): { normalizedPath: string; source: PhotoAlbumSourceDefinition } {
  const normalizedPath = normalizeRemoteDevicePath(rawPath, {
    fullFs: false,
    forWrite: Boolean(options?.forDestructive),
    forDestructive: Boolean(options?.forDestructive),
  });
  const source = matchPhotoAlbumSourceByPath(normalizedPath);
  if (!source) {
    throw new Error(`安全限制：路径不在受支持的相册目录内（${normalizedPath}）`);
  }
  const baseName = path.posix.basename(normalizedPath);
  if (!isSupportedPhotoFileName(baseName)) {
    throw new Error(`不支持的图片文件类型：${baseName}`);
  }
  return { normalizedPath, source };
}

/**
 * 为导入相册的本地文件生成不冲突的远端文件名（同目录重名时自动追加 _1, _2 ...）。
 */
export function buildSafeImportPhotoName(
  localFileName: string,
  existingNames: ReadonlySet<string>,
): string {
  const cleaned = path.basename(localFileName).trim().replace(/[/\\:\0]/g, '_');
  if (!cleaned || !isSupportedPhotoFileName(cleaned)) {
    throw new Error(`不支持导入该文件（仅支持 JPG / PNG / BMP / WebP / GIF）：${localFileName}`);
  }
  const lowerExisting = new Set(Array.from(existingNames, (n) => n.toLowerCase()));
  if (!lowerExisting.has(cleaned.toLowerCase())) {
    return cleaned;
  }

  const ext = path.posix.extname(cleaned);
  const stem = cleaned.slice(0, cleaned.length - ext.length) || 'photo';
  for (let i = 1; i <= 9999; i += 1) {
    const candidate = `${stem}_${i}${ext}`;
    if (!lowerExisting.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${stem}_${Date.now()}${ext}`;
}

export type DirectoryListFn = (dirPath: string) => Promise<DeviceDirectoryListing>;

export async function collectPhotosFromSource(
  source: PhotoAlbumSourceDefinition,
  listDir: DirectoryListFn,
  maxDepth = 4,
): Promise<{ summary: PhotoAlbumSourceSummary; photos: DevicePhotoItem[] }> {
  const photos: DevicePhotoItem[] = [];
  let totalBytes = 0;

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let listing: DeviceDirectoryListing;
    try {
      listing = await listDir(currentDir);
    } catch {
      // 目录尚未创建（例如用户从未用过 AI 拍照）时视为空图库，不阻断其他分类
      return;
    }

    for (const entry of listing.entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.kind === 'dir' && !entry.symlinkTarget) {
        await walk(entry.path, depth + 1);
      } else if (entry.kind === 'file' && isSupportedPhotoFileName(entry.name)) {
        const relDir = path.posix.relative(source.rootPath, path.posix.dirname(entry.path));
        const subAlbum = relDir && relDir !== '.' ? relDir : null;
        const parsedMs = parsePhotoTimestampFromName(entry.name);
        const capturedAtMs = parsedMs ?? entry.modifiedAtMs;
        totalBytes += entry.sizeBytes;
        photos.push({
          id: `${source.id}:${entry.path}`,
          sourceId: source.id,
          name: entry.name,
          path: entry.path,
          subAlbum,
          subAlbumLabel: resolveSubAlbumLabel(source.id, subAlbum),
          sizeBytes: entry.sizeBytes,
          capturedAtMs,
          modifiedAtMs: entry.modifiedAtMs,
          mimeType: guessImageMimeType(entry.name),
        });
      }
    }
  }

  await walk(source.rootPath, 0);

  photos.sort((a, b) => {
    const ta = a.capturedAtMs ?? a.modifiedAtMs ?? 0;
    const tb = b.capturedAtMs ?? b.modifiedAtMs ?? 0;
    if (tb !== ta) return tb - ta;
    return b.name.localeCompare(a.name);
  });

  return {
    summary: {
      id: source.id,
      label: source.label,
      description: source.description,
      rootPath: source.rootPath,
      canUpload: source.canUpload,
      count: photos.length,
      totalBytes,
    },
    photos,
  };
}
