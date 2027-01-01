import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  BackupProgressEvent,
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
  HardPersistenceProgressEvent,
  HistoryWordEntry,
  OtaDownloadProgressEvent,
  OtaSynthesisProgressEvent,
  PhotoAlbumSourceId,
  ReciterWordItem,
  ScreenInputRequest,
  ScreenStreamPacket,
  SimulatorWindowBounds,
  WordbookDatasetTab,
  WordbookEntry,
  WordbookExportFormat,
  WordbookKeyRef,
  WordbookUpsertItem,
  YdopenDesktopApi,
} from '../shared/ipc.js';

const api: YdopenDesktopApi = {
  getSnapshot: () => ipcRenderer.invoke('ydopen:getSnapshot'),
  connectDevice: () => ipcRenderer.invoke('ydopen:connectDevice'),
  provisionAdb: () => ipcRenderer.invoke('ydopen:provisionAdb'),
  selectDevice: (serial) => ipcRenderer.invoke('ydopen:selectDevice', serial),
  pairWirelessDevice: () => ipcRenderer.invoke('ydopen:pairWirelessDevice'),
  connectWirelessDevice: (deviceId, hostOverride, portOverride) =>
    ipcRenderer.invoke('ydopen:connectWirelessDevice', deviceId, hostOverride, portOverride),
  disconnectWirelessDevice: () => ipcRenderer.invoke('ydopen:disconnectWirelessDevice'),
  removeWirelessDevice: (deviceId) => ipcRenderer.invoke('ydopen:removeWirelessDevice', deviceId),
  pickBackupParentDir: () => ipcRenderer.invoke('ydopen:pickBackupParentDir'),
  pickExistingBackupDir: () => ipcRenderer.invoke('ydopen:pickExistingBackupDir'),
  listBackups: () => ipcRenderer.invoke('ydopen:listBackups'),
  createBackup: (options: BackupScopeOptions) => ipcRenderer.invoke('ydopen:createBackup', options),
  deleteBackup: (backupDir: string) => ipcRenderer.invoke('ydopen:deleteBackup', backupDir),
  runFullBackup: (targetParentDir) => ipcRenderer.invoke('ydopen:runFullBackup', targetParentDir),
  verifyBackupDir: (backupDir) => ipcRenderer.invoke('ydopen:verifyBackupDir', backupDir),
  onBackupProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: BackupProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ydopen:backupProgress', handler);
    return () => {
      ipcRenderer.removeListener('ydopen:backupProgress', handler);
    };
  },
  listDerivedImages: () => ipcRenderer.invoke('ydopen:listDerivedImages'),
  buildDerivedImage: (options: BuildDerivedImageOptions) =>
    ipcRenderer.invoke('ydopen:buildDerivedImage', options),
  deleteDerivedImage: (imageId: string) => ipcRenderer.invoke('ydopen:deleteDerivedImage', imageId),
  flashImageToInactiveSlot: (req: FlashInactiveSlotRequest) =>
    ipcRenderer.invoke('ydopen:flashImageToInactiveSlot', req),
  flashHardenedSlot: (options: HardPersistenceOptions) =>
    ipcRenderer.invoke('ydopen:flashHardenedSlot', options),
  restoreStockSlot: () => ipcRenderer.invoke('ydopen:restoreStockSlot'),
  switchSlotAndReboot: () => ipcRenderer.invoke('ydopen:switchSlotAndReboot'),
  confirmActiveSlot: () => ipcRenderer.invoke('ydopen:confirmActiveSlot'),
  rollbackSlotSelection: () => ipcRenderer.invoke('ydopen:rollbackSlotSelection'),
  hotUpdateAgent: (customBinaryPath?: string) =>
    ipcRenderer.invoke('ydopen:hotUpdateAgent', customBinaryPath),
  pickAndHotUpdateAgent: () => ipcRenderer.invoke('ydopen:pickAndHotUpdateAgent'),
  controlService: (id, action) => ipcRenderer.invoke('ydopen:controlService', id, action),
  getServiceDefinition: (id) => ipcRenderer.invoke('ydopen:getServiceDefinition', id),
  saveService: (id, request) => ipcRenderer.invoke('ydopen:saveService', id, request),
  deleteService: (id) => ipcRenderer.invoke('ydopen:deleteService', id),
  resumeCustomServices: () => ipcRenderer.invoke('ydopen:resumeCustomServices'),
  listLocalSshPublicKeys: () => ipcRenderer.invoke('ydopen:listLocalSshPublicKeys'),
  listDeviceSshKeys: () => ipcRenderer.invoke('ydopen:listDeviceSshKeys'),
  addDeviceSshKey: (publicKey: string) =>
    ipcRenderer.invoke('ydopen:addDeviceSshKey', publicKey),
  removeDeviceSshKey: (keyId: string) =>
    ipcRenderer.invoke('ydopen:removeDeviceSshKey', keyId),
  openSshTerminal: (host: string, port?: number) =>
    ipcRenderer.invoke('ydopen:openSshTerminal', host, port),
  listLocalAdbPublicKeys: () => ipcRenderer.invoke('ydopen:listLocalAdbPublicKeys'),
  listDeviceAdbKeys: () => ipcRenderer.invoke('ydopen:listDeviceAdbKeys'),
  addDeviceAdbKey: (publicKey: string) =>
    ipcRenderer.invoke('ydopen:addDeviceAdbKey', publicKey),
  removeDeviceAdbKey: (publicKey: string) =>
    ipcRenderer.invoke('ydopen:removeDeviceAdbKey', publicKey),
  listInstalledApps: () => ipcRenderer.invoke('ydopen:listInstalledApps'),
  pickAndInstallAmr: (launchAfterInstall?: boolean) =>
    ipcRenderer.invoke('ydopen:pickAndInstallAmr', launchAfterInstall),
  installAmrFromPath: (filePath: string, launchAfterInstall?: boolean) =>
    ipcRenderer.invoke('ydopen:installAmrFromPath', filePath, launchAfterInstall),
  launchApp: (appId: string) => ipcRenderer.invoke('ydopen:launchApp', appId),
  uninstallApp: (appId: string) => ipcRenderer.invoke('ydopen:uninstallApp', appId),
  installMiniapp: () => ipcRenderer.invoke('ydopen:installMiniapp'),
  launchMiniapp: () => ipcRenderer.invoke('ydopen:launchMiniapp'),
  uninstallMiniapp: () => ipcRenderer.invoke('ydopen:uninstallMiniapp'),
  pickMiniappSourceDir: () => ipcRenderer.invoke('ydopen:pickMiniappSourceDir'),
  buildDevMiniappFromSource: (req: DevMiniappBuildRequest) =>
    ipcRenderer.invoke('ydopen:buildDevMiniappFromSource', req),
  exportDevMiniappAmr: (
    req: Omit<DevMiniappBuildRequest, 'pushAndLaunch' | 'exportAmrPath'>,
  ) => ipcRenderer.invoke('ydopen:exportDevMiniappAmr', req),
  listDeviceDirectory: (dirPath?: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:listDeviceDirectory', dirPath, fullFs),
  createDeviceDirectory: (dirPath: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:createDeviceDirectory', dirPath, fullFs),
  renameDevicePath: (fromPath: string, toPath: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:renameDevicePath', fromPath, toPath, fullFs),
  deleteDevicePath: (targetPath: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:deleteDevicePath', targetPath, fullFs),
  chmodDevicePath: (
    targetPath: string,
    modeOctal: string,
    fullFs?: boolean,
    recursive?: boolean,
  ) => ipcRenderer.invoke('ydopen:chmodDevicePath', targetPath, modeOctal, fullFs, recursive),
  compressDevicePaths: (paths: string[], archivePath: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:compressDevicePaths', paths, archivePath, fullFs),
  extractDeviceArchive: (archivePath: string, destDir: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:extractDeviceArchive', archivePath, destDir, fullFs),
  readDeviceTextFile: (remotePath: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:readDeviceTextFile', remotePath, fullFs),
  writeDeviceTextFile: (remotePath: string, content: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:writeDeviceTextFile', remotePath, content, fullFs),
  uploadLocalPathsToDevice: (localPaths: string[], remoteDestDir: string, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:uploadLocalPathsToDevice', localPaths, remoteDestDir, fullFs),
  pickAndUploadFilesToDevice: (
    remoteDestDir: string,
    mode: 'files' | 'folder',
    fullFs?: boolean,
  ) => ipcRenderer.invoke('ydopen:pickAndUploadFilesToDevice', remoteDestDir, mode, fullFs),
  downloadDevicePath: (remotePath: string, kind: DeviceFileKind, fullFs?: boolean) =>
    ipcRenderer.invoke('ydopen:downloadDevicePath', remotePath, kind, fullFs),
  exportDevicePathsToFolder: (
    items: Array<{ path: string; kind: 'file' | 'dir' }>,
    fullFs?: boolean,
  ) => ipcRenderer.invoke('ydopen:exportDevicePathsToFolder', items, fullFs),
  listPhotos: (sourceId?: PhotoAlbumSourceId) =>
    ipcRenderer.invoke('ydopen:listPhotos', sourceId),
  pickAndImportPhotos: (sourceId?: PhotoAlbumSourceId) =>
    ipcRenderer.invoke('ydopen:pickAndImportPhotos', sourceId),
  importLocalPhotos: (localPaths: string[], sourceId?: PhotoAlbumSourceId) =>
    ipcRenderer.invoke('ydopen:importLocalPhotos', localPaths, sourceId),
  exportPhotos: (remotePaths: string[]) =>
    ipcRenderer.invoke('ydopen:exportPhotos', remotePaths),
  deletePhotos: (remotePaths: string[]) =>
    ipcRenderer.invoke('ydopen:deletePhotos', remotePaths),
  copyPhotoToClipboard: (remotePath: string) =>
    ipcRenderer.invoke('ydopen:copyPhotoToClipboard', remotePath),
  loadWordbookSnapshot: (preferredTable?: string) =>
    ipcRenderer.invoke('ydopen:loadWordbookSnapshot', preferredTable),
  upsertWordbookEntries: (tableName: string, items: WordbookUpsertItem[]) =>
    ipcRenderer.invoke('ydopen:upsertWordbookEntries', tableName, items),
  deleteWordbookEntries: (tableName: string, keys: WordbookKeyRef[]) =>
    ipcRenderer.invoke('ydopen:deleteWordbookEntries', tableName, keys),
  deleteHistoryEntries: (keys: WordbookKeyRef[]) =>
    ipcRenderer.invoke('ydopen:deleteHistoryEntries', keys),
  exportWordbookEntries: (
    tab: WordbookDatasetTab,
    format: WordbookExportFormat,
    entries: Array<WordbookEntry | HistoryWordEntry>,
  ) => ipcRenderer.invoke('ydopen:exportWordbookEntries', tab, format, entries),
  pickAndParseWordbookImportFile: () =>
    ipcRenderer.invoke('ydopen:pickAndParseWordbookImportFile'),
  loadClassNotesSnapshot: () => ipcRenderer.invoke('ydopen:loadClassNotesSnapshot'),
  exportClassNote: (note: ClassNoteRecord, format: ClassNoteExportFormat) =>
    ipcRenderer.invoke('ydopen:exportClassNote', note, format),
  exportClassNoteAudio: (req) => ipcRenderer.invoke('ydopen:exportClassNoteAudio', req),
  deleteClassNote: (noteId: number) => ipcRenderer.invoke('ydopen:deleteClassNote', noteId),
  loadReciterSnapshot: (preferredBookKey?: string) =>
    ipcRenderer.invoke('ydopen:loadReciterSnapshot', preferredBookKey),
  exportReciterWords: (
    bookName: string,
    format: WordbookExportFormat,
    words: ReciterWordItem[],
  ) => ipcRenderer.invoke('ydopen:exportReciterWords', bookName, format, words),
  loadStockConfigSnapshot: () => ipcRenderer.invoke('ydopen:loadStockConfigSnapshot'),
  addDeviceWifiNetwork: (req: DeviceWifiAddRequest) =>
    ipcRenderer.invoke('ydopen:addDeviceWifiNetwork', req),
  removeDeviceWifiNetwork: (index: number) =>
    ipcRenderer.invoke('ydopen:removeDeviceWifiNetwork', index),
  setParentControlScene: (userId: string, sceneId: string, enabled: boolean) =>
    ipcRenderer.invoke('ydopen:setParentControlScene', userId, sceneId, enabled),
  runStorageCleanup: (targetIds: CleanupTargetId[]) =>
    ipcRenderer.invoke('ydopen:runStorageCleanup', targetIds),
  captureScreenshot: () => ipcRenderer.invoke('ydopen:captureScreenshot'),
  openScreenSimulator: () => ipcRenderer.invoke('ydopen:openScreenSimulator'),
  closeScreenSimulator: () => ipcRenderer.invoke('ydopen:closeScreenSimulator'),
  setSimulatorAlwaysOnTop: (alwaysOnTop: boolean) =>
    ipcRenderer.invoke('ydopen:setSimulatorAlwaysOnTop', alwaysOnTop),
  getSimulatorBounds: () => ipcRenderer.invoke('ydopen:getSimulatorBounds'),
  setSimulatorBounds: (bounds: SimulatorWindowBounds) =>
    ipcRenderer.send('ydopen:setSimulatorBounds', bounds),
  nudgeSimulatorSize: (deltaPx: number | 'reset') =>
    ipcRenderer.invoke('ydopen:nudgeSimulatorSize', deltaPx),
  startScreenStream: () => ipcRenderer.invoke('ydopen:startScreenStream'),
  stopScreenStream: () => ipcRenderer.invoke('ydopen:stopScreenStream'),
  onScreenStreamPacket: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: ScreenStreamPacket,
      previewId?: number,
    ) => {
      try {
        listener(payload);
      } finally {
        // 画布同步处理返回后才释放下一张预览；绘制异常也不能永久阻塞。
        if (previewId !== undefined) ipcRenderer.send('ydopen:screenPreviewDrawn', previewId);
      }
    };
    ipcRenderer.on('ydopen:screenStreamPacket', handler);
    return () => {
      ipcRenderer.removeListener('ydopen:screenStreamPacket', handler);
    };
  },
  onScreenStreamError: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => {
      listener(message);
    };
    ipcRenderer.on('ydopen:screenStreamError', handler);
    return () => {
      ipcRenderer.removeListener('ydopen:screenStreamError', handler);
    };
  },
  sendScreenInput: (req: ScreenInputRequest) =>
    ipcRenderer.invoke('ydopen:sendScreenInput', req),
  copyScreenshotToClipboard: (pngBase64: string) =>
    ipcRenderer.invoke('ydopen:copyScreenshotToClipboard', pngBase64),
  saveScreenshotPng: (pngBase64: string, suggestedName?: string) =>
    ipcRenderer.invoke('ydopen:saveScreenshotPng', pngBase64, suggestedName),
  readDeviceLog: (req: DeviceLogReadRequest) =>
    ipcRenderer.invoke('ydopen:readDeviceLog', req),
  clearDeviceLog: (source: ClearableDeviceLogSource) =>
    ipcRenderer.invoke('ydopen:clearDeviceLog', source),
  exportDeviceLog: (content: string, suggestedName: string) =>
    ipcRenderer.invoke('ydopen:exportDeviceLog', content, suggestedName),
  rebootDevice: () => ipcRenderer.invoke('ydopen:rebootDevice'),
  updateSettings: (patch: DesktopSettingsPatch) =>
    ipcRenderer.invoke('ydopen:updateSettings', patch),
  pickCustomAdbBinary: () => ipcRenderer.invoke('ydopen:pickCustomAdbBinary'),
  openPathInFinder: (targetPath: string) =>
    ipcRenderer.invoke('ydopen:openPathInFinder', targetPath),
  getPathForDroppedFile: (file: unknown) =>
    webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]),
  pickOtaPackageFiles: () => ipcRenderer.invoke('ydopen:pickOtaPackageFiles'),
  inspectOtaPackages: (packagePaths: string[], baseBackupDir?: string) =>
    ipcRenderer.invoke('ydopen:inspectOtaPackages', packagePaths, baseBackupDir),
  synthesizeOtaGoldenStock: (params: {
    baseBackupDir?: string;
    packagePaths: string[];
    label?: string;
  }) => ipcRenderer.invoke('ydopen:synthesizeOtaGoldenStock', params),
  deleteOtaPackage: (fileName: string) =>
    ipcRenderer.invoke('ydopen:deleteOtaPackage', fileName),
  checkOtaUpdate: () => ipcRenderer.invoke('ydopen:checkOtaUpdate'),
  downloadOtaUpdate: (params: { confirmedHost: string; baseBackupDir?: string }) =>
    ipcRenderer.invoke('ydopen:downloadOtaUpdate', params),
  cancelOtaDownload: () => ipcRenderer.invoke('ydopen:cancelOtaDownload'),
  onOtaDownloadProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: OtaDownloadProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ydopen:otaDownloadProgress', handler);
    return () => {
      ipcRenderer.removeListener('ydopen:otaDownloadProgress', handler);
    };
  },
  onOtaSynthesisProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: OtaSynthesisProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ydopen:otaSynthesisProgress', handler);
    return () => {
      ipcRenderer.removeListener('ydopen:otaSynthesisProgress', handler);
    };
  },
  onHardPersistenceProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: HardPersistenceProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ydopen:hardPersistenceProgress', handler);
    return () => {
      ipcRenderer.removeListener('ydopen:hardPersistenceProgress', handler);
    };
  },
};

contextBridge.exposeInMainWorld('ydopen', api);
