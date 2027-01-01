import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BrowserWindow,
  ClipboardItem,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  shell,
} from 'electron';
import type {
  BackupScopeOptions,
  BuildDerivedImageOptions,
  ClassNoteExportFormat,
  ClassNoteRecord,
  CleanupTargetId,
  ClearableDeviceLogSource,
  DesktopSettingsPatch,
  DevMiniappBuildRequest,
  DeviceFileKind,
  DeviceLogReadRequest,
  DeviceWifiAddRequest,
  FlashInactiveSlotRequest,
  HardPersistenceOptions,
  HistoryWordEntry,
  PhotoAlbumSourceId,
  ReciterWordItem,
  ScreenInputRequest,
  SimulatorWindowBounds,
  ServiceAction,
  ServiceSaveRequest,
  WordbookDatasetTab,
  WordbookEntry,
  WordbookExportFormat,
  WordbookKeyRef,
  WordbookUpsertItem,
} from '../shared/ipc.js';
import { ScreenDelivery } from './screenDelivery.js';
import { normalizeThemeMode, readDesktopConfig } from './configStore.js';
import { DesktopBackend } from './desktopBackend.js';
import { ensureYdopenDirs, resolveYdopenPaths } from './paths.js';
import { assertAllowedPhotoRemotePath, guessImageMimeType } from './photoAlbumService.js';
import { formatEntriesForExport, parseWordbookImportText } from './wordbookService.js';
import { formatClassNoteForExport } from './classNoteService.js';

if (!app.isPackaged && !process.env.YDOPEN_HOME?.trim()) {
  console.error(
    '开发环境未激活：未打包运行 Electron 时必须设置 YDOPEN_HOME（请先执行 direnv allow 或 source scripts/dev-env.sh）。',
  );
  process.exit(1);
}

const ydopenPaths = resolveYdopenPaths();
ensureYdopenDirs(ydopenPaths);

// Route Electron's userData into `$YDOPEN_HOME/electron` before app ready so nothing leaks into Application Support.
app.setName('Ydopen');
app.setPath('userData', ydopenPaths.electronDir);

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ydopen-photo',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
  {
    scheme: 'ydopen-audio',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
  {
    scheme: 'ydopen-appicon',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

const photoCacheDir = path.join(ydopenPaths.electronDir, 'photo-cache');
const audioCacheDir = path.join(ydopenPaths.electronDir, 'audio-cache');
const appIconCacheDir = path.join(ydopenPaths.electronDir, 'appicon-cache');
const inFlightPhotoFetches = new Map<string, Promise<Buffer>>();
const inFlightAudioFetches = new Map<string, Promise<string>>();
const inFlightAppIconFetches = new Map<string, Promise<{ buffer: Buffer; mimeType: string } | null>>();
const photoDownloadWaiters: Array<() => void> = [];
let activePhotoDownloads = 0;
const MAX_CONCURRENT_PHOTO_DOWNLOADS = 4;

async function withPhotoDownloadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activePhotoDownloads >= MAX_CONCURRENT_PHOTO_DOWNLOADS) {
    await new Promise<void>((resolve) => {
      photoDownloadWaiters.push(resolve);
    });
  }
  activePhotoDownloads += 1;
  try {
    return await fn();
  } finally {
    activePhotoDownloads -= 1;
    const next = photoDownloadWaiters.shift();
    if (next) next();
  }
}

async function ensureCachedPhotoBuffer(
  cacheKey: string,
  remotePath: string,
): Promise<Buffer> {
  await fs.promises.mkdir(photoCacheDir, { recursive: true });
  const origFile = path.join(photoCacheDir, `${cacheKey}.orig`);
  try {
    return await fs.promises.readFile(origFile);
  } catch {
    // cache miss
  }

  let pending = inFlightPhotoFetches.get(cacheKey);
  if (!pending) {
    pending = withPhotoDownloadSlot(async () => {
      const partFile = `${origFile}.${Date.now()}.part`;
      try {
        await backend.downloadPhotoToLocalFile(remotePath, partFile);
        await fs.promises.rename(partFile, origFile);
        return await fs.promises.readFile(origFile);
      } catch (err) {
        await fs.promises.rm(partFile, { force: true }).catch(() => undefined);
        throw err;
      } finally {
        inFlightPhotoFetches.delete(cacheKey);
      }
    });
    inFlightPhotoFetches.set(cacheKey, pending);
  }
  return pending;
}

function registerPhotoProtocol(): void {
  protocol.handle('ydopen-photo', async (request) => {
    try {
      const parsed = new URL(request.url);
      const rawPath = parsed.searchParams.get('path') ?? '';
      const serial = parsed.searchParams.get('serial') ?? 'default';
      const size = parsed.searchParams.get('size') ?? '0';
      const mtime = parsed.searchParams.get('mtime') ?? '0';
      const kind = parsed.searchParams.get('kind') === 'thumb' ? 'thumb' : 'full';

      const { normalizedPath } = assertAllowedPhotoRemotePath(rawPath);
      const mimeType = guessImageMimeType(normalizedPath);
      const cacheKey = crypto
        .createHash('sha256')
        .update(`${serial}|${normalizedPath}|${size}|${mtime}`)
        .digest('hex')
        .slice(0, 32);

      if (kind === 'thumb') {
        const thumbFile = path.join(photoCacheDir, `${cacheKey}.thumb.jpg`);
        try {
          const thumbBuf = await fs.promises.readFile(thumbFile);
          return new Response(new Uint8Array(thumbBuf), {
            status: 200,
            headers: {
              'Content-Type': 'image/jpeg',
              'Cache-Control': 'public, max-age=3600',
            },
          });
        } catch {
          // generate below
        }

        const origBuf = await ensureCachedPhotoBuffer(cacheKey, normalizedPath);
        // 小图直接返回原图，省去二次重编码开销
        if (origBuf.byteLength > 120 * 1024 && mimeType !== 'image/gif') {
          const img = nativeImage.createFromBuffer(origBuf);
          if (!img.isEmpty()) {
            const imgSize = img.getSize();
            const resized =
              imgSize.width > 420
                ? img.resize({ width: 420, quality: 'good' })
                : img;
            const thumbBuf = resized.toJPEG(82);
            if (thumbBuf.byteLength > 0 && thumbBuf.byteLength < origBuf.byteLength) {
              await fs.promises.writeFile(thumbFile, thumbBuf).catch(() => undefined);
              return new Response(new Uint8Array(thumbBuf), {
                status: 200,
                headers: {
                  'Content-Type': 'image/jpeg',
                  'Cache-Control': 'public, max-age=3600',
                },
              });
            }
          }
        }

        return new Response(new Uint8Array(origBuf), {
          status: 200,
          headers: {
            'Content-Type': mimeType,
            'Cache-Control': 'public, max-age=3600',
          },
        });
      }

      const fullBuf = await ensureCachedPhotoBuffer(cacheKey, normalizedPath);
      return new Response(new Uint8Array(fullBuf), {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Cache-Control': 'public, max-age=3600',
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(msg, { status: 404 });
    }
  });
}

async function ensureCachedAppIcon(
  cacheKey: string,
  appId: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  await fs.promises.mkdir(appIconCacheDir, { recursive: true });
  const dataFile = path.join(appIconCacheDir, `${cacheKey}.img`);
  const metaFile = path.join(appIconCacheDir, `${cacheKey}.mime`);
  const missingFile = path.join(appIconCacheDir, `${cacheKey}.missing`);

  try {
    await fs.promises.access(missingFile);
    return null;
  } catch {
    // not marked missing
  }

  try {
    const [buffer, mimeType] = await Promise.all([
      fs.promises.readFile(dataFile),
      fs.promises.readFile(metaFile, 'utf8'),
    ]);
    if (buffer.byteLength > 0 && mimeType.trim()) {
      return { buffer, mimeType: mimeType.trim() };
    }
  } catch {
    // cache miss
  }

  let pending = inFlightAppIconFetches.get(cacheKey);
  if (!pending) {
    pending = withPhotoDownloadSlot(async () => {
      try {
        const fetched = await backend.readMiniappIconBuffer(appId);
        if (!fetched) {
          await fs.promises.writeFile(missingFile, '1').catch(() => undefined);
          return null;
        }
        await Promise.all([
          fs.promises.writeFile(dataFile, fetched.buffer),
          fs.promises.writeFile(metaFile, fetched.mimeType, 'utf8'),
        ]);
        return fetched;
      } finally {
        inFlightAppIconFetches.delete(cacheKey);
      }
    });
    inFlightAppIconFetches.set(cacheKey, pending);
  }
  return pending;
}

function registerAppIconProtocol(): void {
  protocol.handle('ydopen-appicon', async (request) => {
    try {
      const parsed = new URL(request.url);
      const appId = (parsed.searchParams.get('appId') ?? '').trim();
      const version = (parsed.searchParams.get('version') ?? '0').trim();
      const serial = (parsed.searchParams.get('serial') ?? 'default').trim();
      if (!appId || !/^[a-zA-Z0-9_-]+$/.test(appId)) {
        return new Response('invalid appId', { status: 400 });
      }
      const cacheKey = crypto
        .createHash('sha256')
        .update(`${serial}|${appId}|${version}`)
        .digest('hex')
        .slice(0, 32);

      const icon = await ensureCachedAppIcon(cacheKey, appId);
      if (!icon) {
        return new Response('icon not found', { status: 404 });
      }
      return new Response(new Uint8Array(icon.buffer), {
        status: 200,
        headers: {
          'Content-Type': icon.mimeType,
          'Cache-Control': 'public, max-age=86400',
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(msg, { status: 404 });
    }
  });
}

async function ensureCachedClassNoteAudioFile(options: {
  localAudioPath?: string | null;
  voiceUrl?: string | null;
}): Promise<string> {
  await fs.promises.mkdir(audioCacheDir, { recursive: true });
  const localPath = options.localAudioPath?.trim() || '';
  const cloudUrl = options.voiceUrl?.trim() || '';
  const keyInput = localPath ? `device:${localPath}` : `url:${cloudUrl}`;
  if (!localPath && !cloudUrl) {
    throw new Error('该笔记没有可用的本地或云端录音地址');
  }
  const extFromSource = localPath
    ? path.posix.extname(localPath)
    : (() => {
        try {
          return path.posix.extname(new URL(cloudUrl).pathname);
        } catch {
          return '.mp3';
        }
      })();
  const ext = /^\.[a-z0-9]{2,5}$/i.test(extFromSource) ? extFromSource.toLowerCase() : '.mp3';
  const cacheKey = crypto.createHash('sha256').update(keyInput).digest('hex').slice(0, 32);
  const cachedFile = path.join(audioCacheDir, `${cacheKey}${ext}`);

  if (fs.existsSync(cachedFile)) {
    return cachedFile;
  }

  let pending = inFlightAudioFetches.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      const partFile = `${cachedFile}.${Date.now()}.part`;
      try {
        if (localPath) {
          await backend.downloadDevicePathToLocal(localPath, partFile, 'file', false);
        } else {
          const parsedUrl = new URL(cloudUrl);
          if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
            throw new Error(`不支持的录音协议：${parsedUrl.protocol}`);
          }
          const resp = await fetch(cloudUrl);
          if (!resp.ok) {
            throw new Error(`下载云端录音失败（HTTP ${resp.status}）`);
          }
          const arr = Buffer.from(await resp.arrayBuffer());
          await fs.promises.writeFile(partFile, arr);
        }
        await fs.promises.rename(partFile, cachedFile);
        return cachedFile;
      } catch (err) {
        await fs.promises.rm(partFile, { force: true }).catch(() => undefined);
        throw err;
      } finally {
        inFlightAudioFetches.delete(cacheKey);
      }
    })();
    inFlightAudioFetches.set(cacheKey, pending);
  }
  return pending;
}

function registerAudioProtocol(): void {
  protocol.handle('ydopen-audio', async (request) => {
    try {
      const parsed = new URL(request.url);
      const localAudioPath = parsed.searchParams.get('localPath');
      const voiceUrl = parsed.searchParams.get('voiceUrl');
      const cachedFile = await ensureCachedClassNoteAudioFile({ localAudioPath, voiceUrl });
      return net.fetch(pathToFileURL(cachedFile).toString(), {
        headers: request.headers,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(msg, { status: 404 });
    }
  });
}

const backend = new DesktopBackend(ydopenPaths);
let mainWindow: BrowserWindow | null = null;
let simulatorWindow: BrowserWindow | null = null;
let activeScreenStreamAbort: AbortController | null = null;

const SIMULATOR_DEFAULT_FRAME_WIDTH = 960;
const SIMULATOR_MIN_FRAME_WIDTH = 440;
const SIMULATOR_MAX_FRAME_WIDTH = 1600;
const SIMULATOR_ASPECT = 1000 / 264;
const SIMULATOR_PAD_X = 56;
const SIMULATOR_PAD_Y = 90;

function computeSimulatorWindowSizeForFrameWidth(frameWidth: number): {
  width: number;
  height: number;
} {
  const clampedFrameWidth = Math.max(
    SIMULATOR_MIN_FRAME_WIDTH,
    Math.min(SIMULATOR_MAX_FRAME_WIDTH, Math.round(frameWidth)),
  );
  const frameHeight = Math.round(clampedFrameWidth / SIMULATOR_ASPECT);
  return {
    width: clampedFrameWidth + SIMULATOR_PAD_X,
    height: frameHeight + SIMULATOR_PAD_Y,
  };
}

const screenDelivery = new ScreenDelivery((packet, previewId) => {
  if (simulatorWindow && !simulatorWindow.isDestroyed()) {
    simulatorWindow.webContents.send('ydopen:screenStreamPacket', packet, previewId);
  }
});

function stopActiveScreenStream(): void {
  screenDelivery.reset();
  if (activeScreenStreamAbort) {
    activeScreenStreamAbort.abort();
    activeScreenStreamAbort = null;
  }
}

const WINDOW_BG_DARK = '#09090b';
const WINDOW_BG_LIGHT = '#fafafa';

function resolveMainWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BG_DARK : WINDOW_BG_LIGHT;
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1120,
    height: 800,
    minWidth: 940,
    minHeight: 660,
    title: 'Ydopen',
    backgroundColor: resolveMainWindowBackgroundColor(),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 18, y: 18 },
        }
      : {}),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) {
    void win.loadURL(rendererUrl);
  } else {
    void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

function openOrFocusSimulatorWindow(): BrowserWindow {
  if (simulatorWindow && !simulatorWindow.isDestroyed()) {
    if (simulatorWindow.isMinimized()) {
      simulatorWindow.restore();
    }
    simulatorWindow.show();
    simulatorWindow.focus();
    return simulatorWindow;
  }

  const { width, height } = computeSimulatorWindowSizeForFrameWidth(
    SIMULATOR_DEFAULT_FRAME_WIDTH,
  );
  const minSize = computeSimulatorWindowSizeForFrameWidth(SIMULATOR_MIN_FRAME_WIDTH);
  const maxSize = computeSimulatorWindowSizeForFrameWidth(SIMULATOR_MAX_FRAME_WIDTH);

  const win = new BrowserWindow({
    width,
    height,
    minWidth: minSize.width,
    minHeight: minSize.height,
    maxWidth: maxSize.width,
    maxHeight: maxSize.height,
    title: 'Ydopen 实时同屏',
    transparent: true,
    frame: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    minimizable: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // 保持机身 1000:264 等比缩放，同时扣除顶部工具栏与四周阴影的固定留白
  win.setAspectRatio(SIMULATOR_ASPECT, {
    width: SIMULATOR_PAD_X,
    height: SIMULATOR_PAD_Y,
  });

  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) {
    const url = new URL(rendererUrl);
    url.searchParams.set('mode', 'simulator');
    void win.loadURL(url.toString());
  } else {
    void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'), {
      query: { mode: 'simulator' },
    });
  }

  win.on('closed', () => {
    if (simulatorWindow === win) {
      simulatorWindow = null;
    }
    stopActiveScreenStream();
  });

  simulatorWindow = win;
  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle('ydopen:getSnapshot', () => backend.getSnapshot());
  ipcMain.handle('ydopen:connectDevice', () => backend.connectDevice());
  ipcMain.handle('ydopen:provisionAdb', () => backend.provisionAdb());
  ipcMain.handle('ydopen:selectDevice', (_ev, serial: string | null) =>
    backend.selectDevice(serial),
  );
  ipcMain.handle('ydopen:pairWirelessDevice', () => backend.pairWirelessDevice());
  ipcMain.handle(
    'ydopen:connectWirelessDevice',
    (_ev, deviceId: string, hostOverride?: string, portOverride?: number) =>
      backend.connectWirelessDevice(deviceId, hostOverride, portOverride),
  );
  ipcMain.handle('ydopen:disconnectWirelessDevice', () => backend.disconnectWirelessDevice());
  ipcMain.handle('ydopen:removeWirelessDevice', (_ev, deviceId: string) =>
    backend.removeWirelessDevice(deviceId),
  );

  ipcMain.handle('ydopen:pickBackupParentDir', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择备份保存目录',
      defaultPath: ydopenPaths.backupsDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    return picked.filePaths[0];
  });

  ipcMain.handle('ydopen:pickExistingBackupDir', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择已有原厂备份目录（含 backup-manifest.json）',
      defaultPath: ydopenPaths.backupsDir,
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    return backend.verifyAndSelectBackupDir(picked.filePaths[0]);
  });

  ipcMain.handle('ydopen:listBackups', () => backend.listBackups());
  ipcMain.handle('ydopen:createBackup', (_ev, options: BackupScopeOptions) =>
    backend.createBackup(options, (progress) => {
      mainWindow?.webContents.send('ydopen:backupProgress', progress);
    }),
  );
  ipcMain.handle('ydopen:deleteBackup', (_ev, backupDir: string) =>
    backend.deleteBackup(backupDir),
  );

  ipcMain.handle('ydopen:runFullBackup', (_ev, targetParentDir?: string) =>
    backend.runFullBackup(targetParentDir, (progress) => {
      mainWindow?.webContents.send('ydopen:backupProgress', progress);
    }),
  );

  ipcMain.handle('ydopen:verifyBackupDir', (_ev, backupDir: string) =>
    backend.verifyAndSelectBackupDir(backupDir),
  );

  ipcMain.handle('ydopen:listDerivedImages', () => backend.listDerivedImages());
  ipcMain.handle('ydopen:buildDerivedImage', (_ev, options: BuildDerivedImageOptions) =>
    backend.buildDerivedImage(options, (progress) => {
      mainWindow?.webContents.send('ydopen:hardPersistenceProgress', progress);
    }),
  );
  ipcMain.handle('ydopen:deleteDerivedImage', (_ev, imageId: string) =>
    backend.deleteDerivedImage(imageId),
  );
  ipcMain.handle('ydopen:flashImageToInactiveSlot', (_ev, req: FlashInactiveSlotRequest) =>
    backend.flashImageToInactiveSlot(req, (progress) => {
      mainWindow?.webContents.send('ydopen:hardPersistenceProgress', progress);
    }),
  );

  ipcMain.handle('ydopen:flashHardenedSlot', (_ev, options: HardPersistenceOptions) =>
    backend.flashHardenedSlot(options, (progress) => {
      mainWindow?.webContents.send('ydopen:hardPersistenceProgress', progress);
    }),
  );

  ipcMain.handle('ydopen:restoreStockSlot', () =>
    backend.restoreStockSlot((progress) => {
      mainWindow?.webContents.send('ydopen:hardPersistenceProgress', progress);
    }),
  );

  ipcMain.handle('ydopen:switchSlotAndReboot', () => backend.switchSlotAndReboot());
  ipcMain.handle('ydopen:confirmActiveSlot', () => backend.confirmActiveSlot());
  ipcMain.handle('ydopen:rollbackSlotSelection', () => backend.rollbackSlotSelection());
  ipcMain.handle('ydopen:hotUpdateAgent', (_ev, customBinaryPath?: string) =>
    backend.hotUpdateAgent(customBinaryPath),
  );
  ipcMain.handle('ydopen:pickAndHotUpdateAgent', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择自定义 ARMv7 ydopen-agent 二进制文件',
      properties: ['openFile'],
    });
    const filePath = picked.canceled ? undefined : picked.filePaths[0];
    if (!filePath) {
      return { updated: false, snapshot: await backend.getSnapshot() };
    }
    const snapshot = await backend.hotUpdateAgent(filePath);
    return { updated: true, snapshot };
  });

  ipcMain.handle('ydopen:controlService', (_ev, id: string, action: ServiceAction) =>
    backend.controlService(id, action),
  );
  ipcMain.handle('ydopen:getServiceDefinition', (_ev, id: string) =>
    backend.getServiceDefinition(id),
  );
  ipcMain.handle('ydopen:saveService', (_ev, id: string, request: ServiceSaveRequest) =>
    backend.saveService(id, request),
  );
  ipcMain.handle('ydopen:deleteService', (_ev, id: string) => backend.deleteService(id));
  ipcMain.handle('ydopen:resumeCustomServices', () => backend.resumeCustomServices());
  ipcMain.handle('ydopen:listLocalSshPublicKeys', () => backend.listLocalSshPublicKeys());
  ipcMain.handle('ydopen:listDeviceSshKeys', () => backend.listDeviceSshKeys());
  ipcMain.handle('ydopen:addDeviceSshKey', (_ev, publicKey: string) =>
    backend.addDeviceSshKey(publicKey),
  );
  ipcMain.handle('ydopen:removeDeviceSshKey', (_ev, keyId: string) =>
    backend.removeDeviceSshKey(keyId),
  );
  ipcMain.handle('ydopen:openSshTerminal', (_ev, host: string, port?: number) =>
    backend.openSshTerminal(host, port),
  );

  ipcMain.handle('ydopen:listLocalAdbPublicKeys', () => backend.listLocalAdbPublicKeys());
  ipcMain.handle('ydopen:listDeviceAdbKeys', () => backend.listDeviceAdbKeys());
  ipcMain.handle('ydopen:addDeviceAdbKey', (_ev, publicKey: string) =>
    backend.addDeviceAdbKey(publicKey),
  );
  ipcMain.handle('ydopen:removeDeviceAdbKey', (_ev, publicKey: string) =>
    backend.removeDeviceAdbKey(publicKey),
  );

  ipcMain.handle('ydopen:listInstalledApps', () => backend.listInstalledApps());
  ipcMain.handle('ydopen:pickAndInstallAmr', async (_ev, launchAfterInstall = true) => {
    const picked = await dialog.showOpenDialog({
      title: '选择 Falcon 小程序安装包 (.amr)',
      properties: ['openFile'],
      filters: [{ name: 'Falcon Miniapp (.amr)', extensions: ['amr', 'zip'] }],
    });
    const filePath = picked.canceled ? undefined : picked.filePaths[0];
    if (!filePath) {
      return {
        installed: false,
        fileName: null,
        snapshot: await backend.getSnapshot(),
      };
    }
    const snapshot = await backend.installAmrFromPath(filePath, launchAfterInstall);
    return {
      installed: true,
      fileName: path.basename(filePath),
      snapshot,
    };
  });
  ipcMain.handle(
    'ydopen:installAmrFromPath',
    (_ev, filePath: string, launchAfterInstall = true) =>
      backend.installAmrFromPath(filePath, launchAfterInstall),
  );
  ipcMain.handle('ydopen:launchApp', (_ev, appId: string) => backend.launchApp(appId));
  ipcMain.handle('ydopen:uninstallApp', (_ev, appId: string) => backend.uninstallApp(appId));

  ipcMain.handle('ydopen:installMiniapp', () => backend.installMiniapp());
  ipcMain.handle('ydopen:launchMiniapp', () => backend.launchMiniapp());
  ipcMain.handle('ydopen:uninstallMiniapp', () => backend.uninstallMiniapp());

  ipcMain.handle('ydopen:pickMiniappSourceDir', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择本地 Falcon Miniapp 源码项目目录（含 src/app.js 或 app.js）',
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    return picked.filePaths[0];
  });
  ipcMain.handle('ydopen:buildDevMiniappFromSource', (_ev, req: DevMiniappBuildRequest) =>
    backend.buildDevMiniappFromSource(req),
  );
  ipcMain.handle(
    'ydopen:exportDevMiniappAmr',
    async (_ev, req: Omit<DevMiniappBuildRequest, 'pushAndLaunch' | 'exportAmrPath'>) => {
      const defaultName = `${req.appName?.trim() || path.basename(req.sourceDir) || 'miniapp'}.amr`;
      const saved = await dialog.showSaveDialog({
        title: '编译并导出 Falcon Miniapp 安装包 (.amr)',
        defaultPath: defaultName,
        filters: [{ name: 'Falcon Miniapp (.amr)', extensions: ['amr'] }],
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      return backend.buildDevMiniappFromSource({
        ...req,
        pushAndLaunch: false,
        exportAmrPath: saved.filePath,
      });
    },
  );

  ipcMain.handle(
    'ydopen:listDeviceDirectory',
    (_ev, dirPath?: string, fullFs?: boolean) => backend.listDeviceDirectory(dirPath, fullFs),
  );
  ipcMain.handle(
    'ydopen:createDeviceDirectory',
    (_ev, dirPath: string, fullFs?: boolean) => backend.createDeviceDirectory(dirPath, fullFs),
  );
  ipcMain.handle(
    'ydopen:renameDevicePath',
    (_ev, fromPath: string, toPath: string, fullFs?: boolean) =>
      backend.renameDevicePath(fromPath, toPath, fullFs),
  );
  ipcMain.handle(
    'ydopen:deleteDevicePath',
    (_ev, targetPath: string, fullFs?: boolean) =>
      backend.deleteDevicePath(targetPath, fullFs),
  );
  ipcMain.handle(
    'ydopen:chmodDevicePath',
    (_ev, targetPath: string, modeOctal: string, fullFs?: boolean, recursive?: boolean) =>
      backend.chmodDevicePath(targetPath, modeOctal, fullFs, recursive),
  );
  ipcMain.handle(
    'ydopen:compressDevicePaths',
    (_ev, paths: string[], archivePath: string, fullFs?: boolean) =>
      backend.compressDevicePaths(paths, archivePath, fullFs),
  );
  ipcMain.handle(
    'ydopen:extractDeviceArchive',
    (_ev, archivePath: string, destDir: string, fullFs?: boolean) =>
      backend.extractDeviceArchive(archivePath, destDir, fullFs),
  );
  ipcMain.handle(
    'ydopen:readDeviceTextFile',
    (_ev, remotePath: string, fullFs?: boolean) =>
      backend.readDeviceTextFile(remotePath, fullFs),
  );
  ipcMain.handle(
    'ydopen:writeDeviceTextFile',
    (_ev, remotePath: string, content: string, fullFs?: boolean) =>
      backend.writeDeviceTextFile(remotePath, content, fullFs),
  );
  ipcMain.handle(
    'ydopen:uploadLocalPathsToDevice',
    (_ev, localPaths: string[], remoteDestDir: string, fullFs?: boolean) =>
      backend.uploadLocalPathsToDevice(localPaths, remoteDestDir, fullFs),
  );
  ipcMain.handle(
    'ydopen:pickAndUploadFilesToDevice',
    async (_ev, remoteDestDir: string, mode: 'files' | 'folder', fullFs?: boolean) => {
      const picked = await dialog.showOpenDialog({
        title: mode === 'folder' ? '选择要上传到词典笔的本地文件夹' : '选择要上传到词典笔的文件',
        properties:
          mode === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
      });
      if (picked.canceled || picked.filePaths.length === 0) {
        return null;
      }
      return backend.uploadLocalPathsToDevice(picked.filePaths, remoteDestDir, fullFs);
    },
  );
  ipcMain.handle(
    'ydopen:downloadDevicePath',
    async (_ev, remotePath: string, kind: DeviceFileKind, fullFs?: boolean) => {
      const baseName = path.posix.basename(remotePath) || 'download';
      if (kind === 'dir') {
        const picked = await dialog.showOpenDialog({
          title: `选择导出文件夹「${baseName}」的本地保存位置`,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (picked.canceled || !picked.filePaths[0]) {
          return null;
        }
        const destFolder = path.join(picked.filePaths[0], baseName);
        return backend.downloadDevicePathToLocal(remotePath, destFolder, 'dir', fullFs);
      }
      const saved = await dialog.showSaveDialog({
        title: `导出词典笔文件「${baseName}」`,
        defaultPath: baseName,
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      return backend.downloadDevicePathToLocal(remotePath, saved.filePath, kind, fullFs);
    },
  );
  ipcMain.handle(
    'ydopen:exportDevicePathsToFolder',
    async (
      _ev,
      items: Array<{ path: string; kind: 'file' | 'dir' }>,
      fullFs?: boolean,
    ) => {
      if (!Array.isArray(items) || items.length === 0) return null;
      const picked = await dialog.showOpenDialog({
        title: `选择批量导出 ${items.length} 个项目的本地保存目录`,
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return null;
      }
      const targetRoot = picked.filePaths[0];
      let transferredFiles = 0;
      let totalBytes = 0;
      for (const item of items) {
        const baseName = path.posix.basename(item.path) || 'item';
        const destPath = path.join(targetRoot, baseName);
        const res = await backend.downloadDevicePathToLocal(
          item.path,
          destPath,
          item.kind,
          fullFs,
        );
        transferredFiles += res.transferredFiles;
        totalBytes += res.totalBytes;
      }
      return {
        transferredFiles,
        totalBytes,
        targetPath: targetRoot,
      };
    },
  );

  ipcMain.handle('ydopen:captureScreenshot', () => backend.captureScreenshot());
  ipcMain.handle('ydopen:openScreenSimulator', () => {
    openOrFocusSimulatorWindow();
  });
  ipcMain.handle('ydopen:closeScreenSimulator', () => {
    if (simulatorWindow && !simulatorWindow.isDestroyed()) {
      simulatorWindow.close();
    }
  });
  ipcMain.handle('ydopen:setSimulatorAlwaysOnTop', (_ev, alwaysOnTop: boolean) => {
    if (!simulatorWindow || simulatorWindow.isDestroyed()) {
      return false;
    }
    simulatorWindow.setAlwaysOnTop(alwaysOnTop, 'floating');
    return simulatorWindow.isAlwaysOnTop();
  });
  ipcMain.handle('ydopen:getSimulatorBounds', () => {
    if (!simulatorWindow || simulatorWindow.isDestroyed()) {
      return null;
    }
    return simulatorWindow.getBounds();
  });
  ipcMain.on('ydopen:setSimulatorBounds', (_ev, nextBounds: SimulatorWindowBounds) => {
    if (!simulatorWindow || simulatorWindow.isDestroyed()) {
      return;
    }
    const { width, height } = computeSimulatorWindowSizeForFrameWidth(
      nextBounds.width - SIMULATOR_PAD_X,
    );
    simulatorWindow.setBounds(
      {
        x: Math.round(nextBounds.x),
        y: Math.round(nextBounds.y),
        width,
        height,
      },
      false,
    );
  });
  ipcMain.handle('ydopen:nudgeSimulatorSize', (_ev, deltaPx: number | 'reset') => {
    if (!simulatorWindow || simulatorWindow.isDestroyed()) {
      return;
    }
    const bounds = simulatorWindow.getBounds();
    const targetFrameWidth =
      deltaPx === 'reset'
        ? SIMULATOR_DEFAULT_FRAME_WIDTH
        : bounds.width - SIMULATOR_PAD_X + deltaPx;
    const { width, height } = computeSimulatorWindowSizeForFrameWidth(targetFrameWidth);
    const nextX = Math.round(bounds.x + (bounds.width - width) / 2);
    const nextY = Math.round(bounds.y + (bounds.height - height) / 2);
    simulatorWindow.setBounds({ x: nextX, y: nextY, width, height }, true);
  });
  ipcMain.on('ydopen:screenPreviewDrawn', (event, id: number) => {
    if (event.sender === simulatorWindow?.webContents) screenDelivery.acknowledge(id);
  });
  ipcMain.handle('ydopen:startScreenStream', () => {
    stopActiveScreenStream();
    const ac = new AbortController();
    activeScreenStreamAbort = ac;
    void backend
      .streamLiveScreenFrames(ac.signal, (packet) => {
        if (!ac.signal.aborted) screenDelivery.push(packet);
      })
      .catch((err) => {
        if (!ac.signal.aborted && simulatorWindow && !simulatorWindow.isDestroyed()) {
          const msg = err instanceof Error ? err.message : String(err);
          simulatorWindow.webContents.send('ydopen:screenStreamError', msg);
        }
      })
      .finally(() => {
        if (activeScreenStreamAbort === ac) {
          screenDelivery.reset();
          activeScreenStreamAbort = null;
        }
      });
  });
  ipcMain.handle('ydopen:stopScreenStream', () => {
    stopActiveScreenStream();
  });
  ipcMain.handle('ydopen:sendScreenInput', (_ev, req: ScreenInputRequest) =>
    backend.sendScreenInput(req),
  );
  ipcMain.handle('ydopen:copyScreenshotToClipboard', async (_ev, pngBase64: string) => {
    const buf = Buffer.from(pngBase64, 'base64');
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) {
      throw new Error('截图数据无效，无法复制到剪贴板');
    }
    const pngBlob = new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  });
  ipcMain.handle(
    'ydopen:saveScreenshotPng',
    async (_ev, pngBase64: string, suggestedName?: string) => {
      const defaultName =
        suggestedName?.trim() ||
        `ydopen-screen-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      const saved = await dialog.showSaveDialog({
        title: '保存词典笔屏幕截图',
        defaultPath: defaultName,
        filters: [{ name: 'PNG Image', extensions: ['png'] }],
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      await fs.promises.writeFile(saved.filePath, Buffer.from(pngBase64, 'base64'));
      return saved.filePath;
    },
  );

  ipcMain.handle('ydopen:readDeviceLog', (_ev, req: DeviceLogReadRequest) =>
    backend.readDeviceLog(req),
  );
  ipcMain.handle('ydopen:clearDeviceLog', (_ev, source: ClearableDeviceLogSource) =>
    backend.clearDeviceLog(source),
  );
  ipcMain.handle(
    'ydopen:exportDeviceLog',
    async (_ev, content: string, suggestedName: string) => {
      const saved = await dialog.showSaveDialog({
        title: '导出设备日志文件',
        defaultPath: suggestedName || 'ydopen-device.log',
        filters: [{ name: 'Log File', extensions: ['log', 'txt'] }],
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      await fs.promises.writeFile(saved.filePath, content, 'utf8');
      return saved.filePath;
    },
  );

  ipcMain.handle('ydopen:listPhotos', (_ev, sourceId?: PhotoAlbumSourceId) =>
    backend.listPhotos(sourceId),
  );
  ipcMain.handle('ydopen:pickAndImportPhotos', async (_ev, sourceId?: PhotoAlbumSourceId) => {
    const picked = await dialog.showOpenDialog({
      title: '选择要导入词典笔相册的图片',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'gif'] },
      ],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return null;
    }
    return backend.importLocalPhotos(picked.filePaths, sourceId ?? 'pictures');
  });
  ipcMain.handle(
    'ydopen:importLocalPhotos',
    (_ev, localPaths: string[], sourceId?: PhotoAlbumSourceId) =>
      backend.importLocalPhotos(localPaths, sourceId ?? 'pictures'),
  );
  ipcMain.handle('ydopen:exportPhotos', async (_ev, remotePaths: string[]) => {
    if (remotePaths.length === 0) {
      return null;
    }
    if (remotePaths.length === 1) {
      const singleRemote = remotePaths[0]!;
      const baseName = path.posix.basename(singleRemote);
      const saved = await dialog.showSaveDialog({
        title: `导出图片：${baseName}`,
        defaultPath: baseName,
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      return backend.exportPhotosToLocal(remotePaths, saved.filePath, true);
    }
    const picked = await dialog.showOpenDialog({
      title: `选择保存 ${remotePaths.length} 张图片的本地文件夹`,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    return backend.exportPhotosToLocal(remotePaths, picked.filePaths[0], false);
  });
  ipcMain.handle('ydopen:deletePhotos', (_ev, remotePaths: string[]) =>
    backend.deletePhotos(remotePaths),
  );
  ipcMain.handle('ydopen:copyPhotoToClipboard', async (_ev, remotePath: string) => {
    const { buffer } = await backend.readPhotoBuffer(remotePath);
    const img = nativeImage.createFromBuffer(buffer);
    if (img.isEmpty()) {
      throw new Error('当前图片格式暂不支持直接写入剪贴板，请使用导出功能');
    }
    const pngBlob = new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  });

  ipcMain.handle('ydopen:loadWordbookSnapshot', (_ev, preferredTable?: string) =>
    backend.loadWordbookSnapshot(preferredTable),
  );
  ipcMain.handle(
    'ydopen:upsertWordbookEntries',
    (_ev, tableName: string, items: WordbookUpsertItem[]) =>
      backend.upsertWordbookEntries(tableName, items),
  );
  ipcMain.handle(
    'ydopen:deleteWordbookEntries',
    (_ev, tableName: string, keys: WordbookKeyRef[]) =>
      backend.deleteWordbookEntries(tableName, keys),
  );
  ipcMain.handle('ydopen:deleteHistoryEntries', (_ev, keys: WordbookKeyRef[]) =>
    backend.deleteHistoryEntries(keys),
  );
  ipcMain.handle(
    'ydopen:exportWordbookEntries',
    async (
      _ev,
      tab: WordbookDatasetTab,
      format: WordbookExportFormat,
      entries: Array<WordbookEntry | HistoryWordEntry>,
    ) => {
      if (entries.length === 0) {
        return null;
      }
      const dateStamp = new Date().toISOString().slice(0, 10);
      const prefix = tab === 'wordbook' ? 'ydopen-wordbook' : 'ydopen-history';
      const extMap: Record<WordbookExportFormat, { ext: string; name: string }> = {
        csv: { ext: 'csv', name: 'CSV 表格' },
        markdown: { ext: 'md', name: 'Markdown 文档' },
        anki: { ext: 'txt', name: 'Anki 制表符卡片' },
      };
      const meta = extMap[format];
      const saved = await dialog.showSaveDialog({
        title: `导出 ${entries.length} 条记录为 ${meta.name}`,
        defaultPath: `${prefix}-${dateStamp}.${meta.ext}`,
        filters: [{ name: meta.name, extensions: [meta.ext] }],
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      const content = formatEntriesForExport(format, entries);
      await fs.promises.writeFile(saved.filePath, content, 'utf8');
      return {
        exportedCount: entries.length,
        format,
        filePath: saved.filePath,
      };
    },
  );
  ipcMain.handle('ydopen:pickAndParseWordbookImportFile', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择要导入生词本的词表文件（TXT / CSV）',
      properties: ['openFile'],
      filters: [{ name: '词表文件', extensions: ['txt', 'csv', 'tsv'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    const filePath = picked.filePaths[0];
    const content = await fs.promises.readFile(filePath, 'utf8');
    const items = parseWordbookImportText(content);
    if (items.length === 0) {
      throw new Error('文件中未解析到有效词条（每行支持 单词<Tab>释义 或 单词,释义）');
    }
    return {
      fileName: path.basename(filePath),
      items,
    };
  });

  ipcMain.handle('ydopen:loadClassNotesSnapshot', () => backend.loadClassNotesSnapshot());
  ipcMain.handle(
    'ydopen:exportClassNote',
    async (_ev, note: ClassNoteRecord, format: ClassNoteExportFormat) => {
      const safeStem = (note.title || `classnote-${note.noteId}`)
        .replace(/[/\\:*?"<>|]/g, '_')
        .trim();
      const extMap: Record<ClassNoteExportFormat, { ext: string; name: string }> = {
        markdown: { ext: 'md', name: 'Markdown 笔记' },
        txt: { ext: 'txt', name: '纯文本逐字稿' },
        srt: { ext: 'srt', name: 'SRT 字幕文件' },
      };
      const meta = extMap[format];
      const saved = await dialog.showSaveDialog({
        title: `导出课堂笔记为 ${meta.name}`,
        defaultPath: `${safeStem}.${meta.ext}`,
        filters: [{ name: meta.name, extensions: [meta.ext] }],
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      const content = formatClassNoteForExport(note, format);
      await fs.promises.writeFile(saved.filePath, content, 'utf8');
      return {
        format,
        filePath: saved.filePath,
      };
    },
  );
  ipcMain.handle(
    'ydopen:exportClassNoteAudio',
    async (
      _ev,
      req: {
        localAudioPath?: string | null;
        voiceUrl?: string | null;
        suggestedTitle: string;
      },
    ) => {
      const cachedFile = await ensureCachedClassNoteAudioFile({
        localAudioPath: req.localAudioPath,
        voiceUrl: req.voiceUrl,
      });
      const ext = path.extname(cachedFile) || '.mp3';
      const safeStem = (req.suggestedTitle || 'classnote-audio')
        .replace(/[/\\:*?"<>|]/g, '_')
        .trim();
      const saved = await dialog.showSaveDialog({
        title: '导出课堂原始录音',
        defaultPath: `${safeStem}${ext}`,
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      await fs.promises.copyFile(cachedFile, saved.filePath);
      return saved.filePath;
    },
  );
  ipcMain.handle('ydopen:deleteClassNote', (_ev, noteId: number) =>
    backend.deleteClassNote(noteId),
  );

  ipcMain.handle('ydopen:loadReciterSnapshot', (_ev, preferredBookKey?: string) =>
    backend.loadReciterSnapshot(preferredBookKey),
  );
  ipcMain.handle(
    'ydopen:exportReciterWords',
    async (
      _ev,
      bookName: string,
      format: WordbookExportFormat,
      words: ReciterWordItem[],
    ) => {
      if (words.length === 0) return null;
      const safeStem = (bookName || 'reciter-words')
        .replace(/[/\\:*?"<>|]/g, '_')
        .trim();
      const extMap: Record<WordbookExportFormat, { ext: string; name: string }> = {
        csv: { ext: 'csv', name: 'CSV 表格' },
        markdown: { ext: 'md', name: 'Markdown 文档' },
        anki: { ext: 'txt', name: 'Anki 制表符卡片' },
      };
      const meta = extMap[format];
      const saved = await dialog.showSaveDialog({
        title: `导出 ${words.length} 个词条为 ${meta.name}`,
        defaultPath: `${safeStem}.${meta.ext}`,
        filters: [{ name: meta.name, extensions: [meta.ext] }],
      });
      if (saved.canceled || !saved.filePath) {
        return null;
      }
      const normalizedEntries: HistoryWordEntry[] = words.map((w) => ({
        word: w.word,
        pos: '',
        translation: w.translation,
        rawTranslate: w.translation,
        srcLang: 'en',
        dstLang: 'zh-CHS',
        dictType: 406,
        wordgroupType: 1,
        timestampMs: null,
      }));
      const content = formatEntriesForExport(format, normalizedEntries);
      await fs.promises.writeFile(saved.filePath, content, 'utf8');
      return {
        exportedCount: words.length,
        format,
        filePath: saved.filePath,
      };
    },
  );

  ipcMain.handle('ydopen:loadStockConfigSnapshot', () => backend.loadStockConfigSnapshot());
  ipcMain.handle('ydopen:addDeviceWifiNetwork', (_ev, req: DeviceWifiAddRequest) =>
    backend.addDeviceWifiNetwork(req),
  );
  ipcMain.handle('ydopen:removeDeviceWifiNetwork', (_ev, index: number) =>
    backend.removeDeviceWifiNetwork(index),
  );
  ipcMain.handle(
    'ydopen:setParentControlScene',
    (_ev, userId: string, sceneId: string, enabled: boolean) =>
      backend.setParentControlScene(userId, sceneId, enabled),
  );
  ipcMain.handle('ydopen:runStorageCleanup', (_ev, targetIds: CleanupTargetId[]) =>
    backend.runStorageCleanup(targetIds),
  );

  ipcMain.handle('ydopen:pickOtaPackageFiles', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择官方固件更新包（可多选连续增量包）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '官方固件更新包', extensions: ['img'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return [];
    }
    return picked.filePaths;
  });
  ipcMain.handle(
    'ydopen:inspectOtaPackages',
    (_ev, packagePaths: string[], baseBackupDir?: string) =>
      backend.inspectOtaPackages(packagePaths, baseBackupDir),
  );
  ipcMain.handle('ydopen:deleteOtaPackage', (_ev, fileName: string) =>
    backend.deleteOtaPackage(fileName),
  );
  ipcMain.handle('ydopen:checkOtaUpdate', () => backend.checkOtaUpdate());
  ipcMain.handle(
    'ydopen:downloadOtaUpdate',
    (_ev, params: { confirmedHost: string; baseBackupDir?: string }) =>
      backend.downloadOtaUpdate(params, (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('ydopen:otaDownloadProgress', event);
        }
      }),
  );
  ipcMain.handle('ydopen:cancelOtaDownload', () => backend.cancelOtaDownload());
  ipcMain.handle(
    'ydopen:synthesizeOtaGoldenStock',
    async (
      _ev,
      params: { baseBackupDir?: string; packagePaths: string[]; label?: string },
    ) => {
      const result = await backend.synthesizeOtaGoldenStock(params, (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('ydopen:otaSynthesisProgress', event);
        }
      });
      const snapshot = await backend.getSnapshot();
      return { result, snapshot };
    },
  );

  ipcMain.handle('ydopen:rebootDevice', () => backend.rebootDevice());

  ipcMain.handle('ydopen:updateSettings', async (_ev, patch: DesktopSettingsPatch) => {
    const next = await backend.updateSettings(patch);
    if (patch.themeMode) {
      nativeTheme.themeSource = normalizeThemeMode(patch.themeMode);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setBackgroundColor(resolveMainWindowBackgroundColor());
      }
    }
    return next;
  });
  ipcMain.handle('ydopen:pickCustomAdbBinary', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择外部 adb 可执行文件',
      properties: ['openFile'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    return picked.filePaths[0];
  });
  ipcMain.handle('ydopen:openPathInFinder', async (_ev, targetPath: string) => {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`目录或文件不存在：${resolved}`);
    }
    const errMsg = await shell.openPath(resolved);
    if (errMsg) {
      throw new Error(`无法在系统中打开路径：${errMsg}`);
    }
  });
}

void app.whenReady().then(() => {
  const initialConfig = readDesktopConfig(ydopenPaths);
  nativeTheme.themeSource = normalizeThemeMode(initialConfig.themeMode);
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(resolveMainWindowBackgroundColor());
    }
  });

  registerPhotoProtocol();
  registerAudioProtocol();
  registerAppIconProtocol();
  registerIpcHandlers();
  mainWindow = createMainWindow();

  // Trigger non-blocking ADB auto-provisioning in the background on startup.
  void backend.provisionAdb().catch(() => undefined);

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      mainWindow = createMainWindow();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
});

app.on('before-quit', () => {
  stopActiveScreenStream();
  void backend.dispose();
});

app.on('window-all-closed', () => {
  stopActiveScreenStream();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
