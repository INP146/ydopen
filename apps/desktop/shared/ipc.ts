import type { SlotSuffix } from './partitions.js';

export const YDOPEN_DESKTOP_VERSION = '0.1.0';
export const YDOPEN_BUNDLED_AGENT_VERSION = '0.1.0';
export const YDOPEN_BUNDLED_MINIAPP_VERSION = '0.1.0';
export const YDOPEN_PROTOCOL_EPOCH = 3;

export interface PathsSummary {
  homeDir: string;
  configFile: string;
  adbDir: string;
  sshDir: string;
  toolsDir: string;
  platformToolsDir: string;
  backupsDir: string;
  imagesDir: string;
  otaPackagesDir: string;
  logsDir: string;
  electronDir: string;
}

export interface AdbToolStatus {
  ready: boolean;
  adbPath: string;
  version: string | null;
  libusb: boolean;
  error?: string;
}

export interface UsbDeviceInfo {
  serial: string;
  state: 'device' | 'unauthorized' | 'offline' | 'unknown';
  usb?: string;
  product?: string;
  model?: string;
  device?: string;
  transportId?: string;
}

export interface AbSlotEntryState {
  priority: number;
  successfulBoot: number;
  triesRemaining: number;
}

export interface AbBootMiscSummary {
  slotA: AbSlotEntryState;
  slotB: AbSlotEntryState;
  lastBoot: number | null;
  crcValid: boolean;
}

/**
 * Determines whether the currently running `activeSlot` has been confirmed in `misc`.
 *
 * Note on Youdao X8 `update_engine` (`rkbootloader.cpp` `setSlotSucceed` / `--misc=now`):
 * Unlike stock Rockchip/AVB where `successful_boot` is set to `1`, Youdao's `setSlotSucceed()`
 * intentionally writes `priority = 15`, `tries_remaining = 3`, `successful_boot = 0`, and
 * `last_boot = now_slot` (0 for `_a`, 1 for `_b`) so U-Boot's 3-try bootloop watchdog stays active.
 * During an unconfirmed trial boot after `--misc=other`, U-Boot decrements `tries_remaining` to `< 3`
 * and `last_boot` still points to the previous slot.
 */
export function isAbActiveSlotConfirmed(
  activeSlot: SlotSuffix,
  abState: AbBootMiscSummary,
): boolean {
  if (!abState.crcValid) {
    return false;
  }
  const activeIndex = activeSlot === '_a' ? 0 : 1;
  const active = activeSlot === '_a' ? abState.slotA : abState.slotB;
  const inactive = activeSlot === '_a' ? abState.slotB : abState.slotA;

  if (active.priority <= 0 || active.priority < inactive.priority) {
    return false;
  }
  if (active.successfulBoot === 1) {
    return true;
  }
  return active.triesRemaining >= 3 && abState.lastBoot === activeIndex;
}

export interface PreRootReleaseSummary {
  schema: number;
  recipeId: string | null;
  recipeRev: number | null;
  osVersion: string | null;
  baseBackupId: string | null;
  bakedAgentVersion: string | null;
  builtAt: string | null;
}

export interface PreRootDeviceProbe {
  hardwareModel: string | null;
  osVersion: string;
  buildTime: string | null;
  release: PreRootReleaseSummary | null;
  recipeCompatible: boolean;
  unsupportedReason?: string;
}

export type DeviceConnectionMode =
  | 'no-adb'
  | 'disconnected'
  | 'adb-not-ready'
  | 'agent-online'
  | 'hardened-agent-offline'
  | 'stock-root-ready'
  | 'hardened-needs-root'
  | 'stock-needs-root'
  | 'unsupported-firmware';

export type ConnectionTransport = 'none' | 'usb' | 'wireless';

export interface DeviceConnectionSummary {
  mode: DeviceConnectionMode;
  transport: ConnectionTransport;
  serial: string | null;
  adbState: UsbDeviceInfo['state'] | null;
  wirelessHost: string | null;
  wirelessPort: number | null;
  wirelessDeviceId: string | null;
  preRoot: PreRootDeviceProbe | null;
  agentNeedsHotSync: boolean;
  miniappNeedsSync: boolean;
  standbySlotNeedsSync: boolean;
}

export interface DeviceSystemOverview {
  hardwareModel: string;
  osVersion: string;
  buildTime: string | null;
  activeSlot: SlotSuffix;
  activeRootDev: string;
  inactiveSlot: SlotSuffix;
  inactiveRootDev: string;
  activeSlotHardened: boolean;
  inactiveSlotHardened?: boolean | null;
  inactiveSlotRecipeId?: string | null;
  inactiveSlotRecipeRev?: number | null;
  otaDisabled: boolean;
  abState: AbBootMiscSummary;
  erofsBlockSize: number;
  erofsBlocks: number;
  erofsImageBytes: number;
  totalMemMb: number;
  availableMemMb?: number;
  totalUserdiskBytes?: number;
  freeUserdiskBytes: number;
  cpuUsagePercent?: number | null;
  cpuCores?: number;
  loadAvg?: [number, number, number] | null;
  release?: PreRootReleaseSummary | null;
}

export interface RootSessionStatus {
  connected: boolean;
  authenticated: boolean;
  identity: string | null;
  overview: DeviceSystemOverview | null;
  error?: string;
}

export type BackupKind = 'golden-stock' | 'custom';

export type BackupEntryRole =
  | 'boot-hardware'
  | 'pre-ab'
  | 'active-system'
  | 'inactive-system'
  | 'userdata-archive'
  | 'userdata-raw';

export interface BackupScopeFlags {
  bootAndParam: boolean;
  activeSystem: boolean;
  inactiveSystem: boolean;
  userdata: boolean;
  userdataRawImg?: boolean;
}

export interface BackupScopeOptions {
  bootAndParam?: boolean;
  activeSystem?: boolean;
  inactiveSystem?: boolean;
  userdata?: boolean;
  userdataRawImg?: boolean;
  label?: string;
  targetParentDir?: string;
}

export interface BackupEntryManifest {
  name: string;
  role: BackupEntryRole;
  devicePath: string;
  fileName: string;
  sizeBytes: number;
  partitionBytes: number;
  sha256: string;
  erofsBlocks?: number;
}

export interface OtaSynthesisSourceMeta {
  baseBackupId: string;
  baseOsVersion: string;
  targetOsVersion: string;
  packageChain: Array<{
    fileName: string;
    baseVersion: string | null;
    targetVersion: string;
    sha256: string;
    sizeBytes: number;
  }>;
  hasUpdatedBootImage: boolean;
}

export interface BackupManifest {
  schemaVersion: 1;
  backupId?: string;
  kind?: BackupKind;
  protected?: boolean;
  label?: string;
  activeSlotHardened?: boolean;
  createdByDesktopVersion?: string;
  scope?: BackupScopeFlags;
  otaSource?: OtaSynthesisSourceMeta;
  createdAt: string;
  hardwareModel: string;
  osVersion: string;
  activeSlot: SlotSuffix;
  activeRootDev: string;
  entries: BackupEntryManifest[];
}

export interface OtaAuditCheckSummary {
  id: string;
  label: string;
  passed: boolean;
  severity: 'error' | 'warning' | 'info';
  detail: string;
}

export interface OtaPackageSummary {
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  baseVersion: string | null;
  targetVersion: string;
  isDiffPackage: boolean;
  systemPayloadKind: 'hdiff' | 'erofs' | 'unknown' | 'missing';
  hasBootImage: boolean;
  fipSecureBootDisabled: boolean;
  bootFitSafe: boolean;
}

export interface OtaInspectReport {
  ok: boolean;
  baseVersion: string | null;
  targetVersion: string | null;
  packages: OtaPackageSummary[];
  checks: OtaAuditCheckSummary[];
}

/** 设备原厂 `ota_mgr` 当次 `chk_ver` 返回的更新信息；地址只留在主进程内存，不落盘、不写日志。 */
export interface OtaPackageOffer {
  targetVersion: string;
  releaseNotes?: string | null;
  url: string;
  sizeBytes: number;
  md5: string;
}

/** 下载前展示给用户确认的摘要。 */
export interface OtaPackageOfferSummary {
  targetVersion: string;
  releaseNotes: string | null;
  host: string;
  sizeBytes: number;
}

/** `$YDOPEN_HOME/ota-packages/` 中由桌面端下载的更新包；目录本身是唯一来源，不另存索引。 */
export interface LocalOtaPackage {
  fileName: string;
  filePath: string;
  targetVersion: string;
  /** 增量包要求的起始版本；全量包、未下完或包头无法读取时为 null */
  baseVersion: string | null;
  /** `partial` 为可续传的未完成下载，`invalid` 为包头无法读取或与文件名不符 */
  state: 'ready' | 'partial' | 'invalid';
  sizeBytes: number;
  modifiedAt: string;
}

export interface OtaDownloadResult {
  packagePath: string;
  report: OtaInspectReport;
}

export interface OtaDownloadProgressEvent {
  phase: 'downloading' | 'verifying' | 'completed';
  receivedBytes: number;
  totalBytes: number;
}

export interface OtaSynthesisProgressEvent {
  phase: 'auditing' | 'extracting' | 'patching' | 'verifying' | 'finalizing' | 'completed' | 'failed';
  stepIndex: number;
  totalSteps: number;
  message: string;
}

export interface OtaSynthesisResult {
  backupDir: string;
  manifest: BackupManifest;
  report: OtaInspectReport;
}

export interface BackupVerificationResult {
  valid: boolean;
  backupDir: string;
  manifest: BackupManifest | null;
  isGoldenStock?: boolean;
  protected?: boolean;
  checkedFiles: number;
  totalBytes: number;
  error?: string;
}

export interface BackupSummary {
  backupId: string;
  backupDir: string;
  kind: BackupKind;
  isGoldenStock: boolean;
  protected: boolean;
  label: string | null;
  createdAt: string;
  hardwareModel: string;
  osVersion: string;
  activeSlot: SlotSuffix;
  entryCount: number;
  totalBytes: number;
  hasSystemImage: boolean;
  hasUserdataArchive: boolean;
}

export interface BackupProgressEvent {
  phase: 'preparing' | 'pulling' | 'verifying' | 'completed' | 'failed';
  currentEntry: string | null;
  completedEntries: number;
  totalEntries: number;
  completedBytes: number;
  totalBytes: number;
  message: string;
}

export interface DerivedImageManifest {
  schemaVersion: 1;
  imageId: string;
  label: string;
  createdAt: string;
  createdByDesktopVersion: string;
  baseBackupId: string;
  baseBackupDir: string;
  hardwareModel: string;
  osVersion: string;
  recipeId: string;
  recipeRev: number;
  bakedAgentVersion: string;
  fileName: 'system.erofs';
  sizeBytes: number;
  erofsBlocks: number;
  erofsBlockSize: number;
  sha256: string;
}

export interface DerivedImageVerificationResult {
  valid: boolean;
  imageDir: string;
  manifest: DerivedImageManifest | null;
  error?: string;
}

export interface BuildDerivedImageOptions {
  goldenBackupDir?: string;
  rootPassword: string;
  label?: string;
}

export type FlashImageSource =
  | { kind: 'derived-image'; imageId: string }
  | { kind: 'golden-stock'; backupDir: string };

export type PostFlashAction = 'switch-and-reboot' | 'sync-standby-only';

export interface FlashInactiveSlotRequest {
  source: FlashImageSource;
  postFlashAction: PostFlashAction;
  /**
   * When true (default for OTA-synthesized golden stocks carrying an updated `boot.emmc`),
   * also flashes and physically verifies the currently INACTIVE A/B `boot_<slot>` partition.
   */
  syncInactiveBoot?: boolean;
}

export interface HardPersistenceOptions {
  rootPassword: string;
  label?: string;
}

export interface HardPersistenceProgressEvent {
  phase:
    | 'preflight'
    | 'deploy-bins'
    | 'copy-rootfs'
    | 'patch-rootfs'
    | 'pack-erofs'
    | 'pull-derived-image'
    | 'push-stock-image'
    | 'validate-erofs'
    | 'flash-slot'
    | 'verify-readback'
    | 'switch-reboot'
    | 'completed'
    | 'failed';
  stepIndex: number;
  totalSteps: number;
  message: string;
}

export interface HardPersistenceFlashResult {
  mode?: 'harden' | 'restore-stock' | 'flash-derived';
  imageId?: string;
  sourceSlot: SlotSuffix;
  targetSlot: SlotSuffix;
  targetDevicePath: string;
  imageBytes: number;
  erofsBlocks: number;
  sha256: string;
  switchedAndRebooted?: boolean;
  bootSynced?: {
    partitionName: 'boot_a' | 'boot_b';
    devicePath: string;
    sizeBytes: number;
    sha256: string;
  };
}

export const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'enable', 'disable'] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

export type ServiceState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'waiting'
  | 'backoff'
  | 'failed';

/** 内置服务的固定 id；列表展示不依赖它们，只有断线保护等专属逻辑会用到。 */
export const SERVICE_SSH = 'ssh';
export const SERVICE_USB_ADB = 'usb-adb';
export const SERVICE_APP_GUARD = 'app-guard';

/** 词典笔上的一个服务，语义见 `docs/system-services.md` 第 3 节。 */
export interface ServiceSummary {
  id: string;
  kind: 'builtin' | 'custom';
  name: string;
  description: string;
  /** 开机自启，与当前是否运行无关。 */
  enabled: boolean;
  /** 现在是否应该运行；实际情况见 `state`。 */
  active: boolean;
  state: ServiceState;
  pid: number | null;
  uptimeSec: number | null;
  detail: string | null;
  lastError: string | null;
  /** 以下三项只对自定义服务有意义。 */
  restarts: number;
  lastExit: { reason: string; at: number } | null;
  /** 运行中的进程仍在用修改前的定义。 */
  needsRestart: boolean;
}

export const SERVICE_RESTART_POLICIES = ['never', 'on-failure', 'always'] as const;
export type ServiceRestartPolicy = (typeof SERVICE_RESTART_POLICIES)[number];

/** 自定义服务的定义，字段含义与校验规则见 `docs/system-services.md` 第 3.2 节。 */
export interface ServiceDefinition {
  schema: 1;
  name: string;
  description: string;
  /** 直接执行的程序与参数，不经过 shell。 */
  exec: string[];
  workingDirectory: string | null;
  environment: Record<string, string>;
  restart: ServiceRestartPolicy;
  stopTimeoutSec: number;
}

export interface ServiceSaveRequest {
  definition: ServiceDefinition;
  /** 已有同名服务时报错，而不是替换它。 */
  createOnly: boolean;
  makeExecutable: boolean;
}

/** `bootGuard`：连续多次开机未能稳定；`fallbackAgent`：运行的是只读保底版 Agent。 */
export type CustomServicesPauseReason = 'bootGuard' | 'fallbackAgent';

/** 谁能连上这支笔，与服务是否在运行无关。 */
export interface DeviceAccessSummary {
  ssh: {
    port: number;
    wifiIps: string[];
    hostKeyFingerprint: string | null;
    hostKeyPublic: string | null;
    authorizedKeysCount: number;
  };
  adb: { authorizedKeysCount: number };
}

export interface AdbAuthorizedKeyEntry {
  key: string;
  comment: string;
  source: 'userdisk' | 'rootfs-fallback' | string;
}

export interface AdbAuthorizedKeysSnapshot {
  keys: AdbAuthorizedKeyEntry[];
  writablePath: string;
  fallbackPath: string;
}

export interface LocalAdbPublicKey {
  fileName: string;
  filePath: string;
  source: 'ydopen-home' | 'system-android';
  key: string;
  comment: string;
  keyPreview: string;
}

export type AgentRunningFrom = 'userdisk' | 'rootfs-fallback' | 'custom';

export interface AgentLiveSummary {
  reachable: boolean;
  version: string | null;
  protocolEpoch: number | null;
  runningFrom: AgentRunningFrom | null;
  recipeId: string | null;
  recipeRev: number | null;
  pid: number | null;
  uptimeSec: number | null;
  /** Agent 离线时为空；原厂 ADB root 模式下只含防清退一项。 */
  services: ServiceSummary[];
  /** 自定义服务为什么没有启动；正常时为 null。 */
  customServicesPaused: CustomServicesPauseReason | null;
  access: DeviceAccessSummary | null;
  appsCount: number;
}

export interface InstalledMiniappSummary {
  appId: string;
  appName: string;
  version: string;
  supportUninstall: boolean;
  isSystemApp: boolean;
  isCompanion: boolean;
}

export interface SshAuthorizedKeyEntry {
  keyId: string;
  keyType: string;
  keyPreview: string;
  comment: string;
  rawLine: string;
  tunnelOnly?: boolean;
}

export interface LocalSshPublicKey {
  fileName: string;
  filePath: string;
  keyId: string;
  keyType: string;
  keyPreview: string;
  comment: string;
  publicKey: string;
}

export interface ScreenshotCaptureResult {
  pngBase64: string;
  width: number;
  height: number;
  byteLength: number;
  capturedAt: string;
}

export interface ScreenStreamPacket {
  dirtyX: number;
  dirtyY: number;
  dirtyW: number;
  dirtyH: number;
  screenAwake: boolean;
  brightness: number;
  isKeyframe: boolean;
  /** Device-side capture + rotate + LZ4 encode time in milliseconds */
  deviceEncodeMs: number;
  compressedBytes: number;
  /** 普通块为逻辑 RGBA；预览为物理方向的 140×468 BGRA。心跳无像素。 */
  pixelFormat: 'rgba' | 'preview-bgra';
  pixels: Uint8Array<ArrayBuffer> | null;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export type ScreenInputRequest =
  | { action: 'touch_down'; x: number; y: number; autoWake?: boolean }
  | { action: 'touch_move'; x?: number; y?: number; points?: ScreenPoint[] }
  | { action: 'touch_up' }
  | { action: 'tap'; x: number; y: number; durationMs?: number; autoWake?: boolean }
  | {
      action: 'swipe';
      x: number;
      y: number;
      toX: number;
      toY: number;
      durationMs?: number;
      steps?: number;
      autoWake?: boolean;
    }
  | { action: 'key'; key: 'home' | 'power' }
  | { action: 'screen_power'; mode: 'on' | 'off' | 'toggle' };

export interface ScreenInputResponse {
  ok: boolean;
  screenAwake: boolean;
}

export type ServiceLogSource = `service:${string}`;
export type DeviceLogSource = 'agent' | 'sshd' | 'adbd' | 'miniapp' | 'ota' | ServiceLogSource;
export type ClearableDeviceLogSource = 'agent' | 'sshd' | 'adbd' | ServiceLogSource;

export interface DeviceLogReadRequest {
  source: DeviceLogSource;
  fileName?: string;
  maxBytes?: number;
}

export interface DeviceLogReadResult {
  source: DeviceLogSource;
  path: string | null;
  selectedFile: string | null;
  availableFiles: string[];
  exists: boolean;
  totalBytes: number;
  truncated: boolean;
  content: string;
}

export type DeviceFileKind = 'dir' | 'file' | 'symlink' | 'other';

export interface DeviceFileEntry {
  name: string;
  path: string;
  kind: DeviceFileKind;
  sizeBytes: number;
  modifiedAtMs: number | null;
  modeOctal: string;
  symlinkTarget: string | null;
}

export interface DeviceDirectoryListing {
  currentPath: string;
  parentPath: string | null;
  writable: boolean;
  fullFs: boolean;
  entries: DeviceFileEntry[];
}

export interface FileTransferResult {
  transferredFiles: number;
  totalBytes: number;
  targetPath: string;
}

export interface DeviceTextFileContent {
  path: string;
  content: string;
  sizeBytes: number;
  writable: boolean;
}

export type PhotoAlbumSourceId = 'pictures' | 'little-p' | 'ai-camera' | 'failed-ocr';

export interface PhotoAlbumSourceSummary {
  id: PhotoAlbumSourceId;
  label: string;
  description: string;
  rootPath: string;
  canUpload: boolean;
  count: number;
  totalBytes: number;
}

export interface DevicePhotoItem {
  id: string;
  sourceId: PhotoAlbumSourceId;
  name: string;
  path: string;
  subAlbum: string | null;
  subAlbumLabel: string | null;
  sizeBytes: number;
  capturedAtMs: number | null;
  modifiedAtMs: number | null;
  mimeType: string;
}

export interface PhotoAlbumListing {
  deviceSerial: string;
  sources: PhotoAlbumSourceSummary[];
  activeSource: PhotoAlbumSourceId;
  photos: DevicePhotoItem[];
  fetchedAt: string;
}

export interface PhotoExportResult {
  exportedCount: number;
  totalBytes: number;
  targetPath: string;
}

export interface PhotoImportResult {
  importedCount: number;
  totalBytes: number;
  targetDir: string;
  importedPaths: string[];
}

export interface PhotoDeleteResult {
  deletedCount: number;
  deletedPaths: string[];
}

export type WordbookDatasetTab = 'wordbook' | 'history';
export type WordbookExportFormat = 'csv' | 'markdown' | 'anki';

export interface WordbookExamplePair {
  eng: string;
  translation: string;
}

export interface WordbookAccountTable {
  tableName: string;
  accountKey: string;
  label: string;
  activeCount: number;
}

export interface WordbookEntry {
  word: string;
  pos: string;
  translation: string;
  rawTranslate: string;
  srcLang: string;
  dstLang: string;
  dictType: number;
  wordgroupType: number;
  langType: number;
  timestampMs: number | null;
  examples: WordbookExamplePair[];
  synced: boolean;
}

export interface HistoryWordEntry {
  word: string;
  pos: string;
  translation: string;
  rawTranslate: string;
  srcLang: string;
  dstLang: string;
  dictType: number;
  wordgroupType: number;
  timestampMs: number | null;
}

export interface WordbookSnapshot {
  deviceSerial: string;
  tables: WordbookAccountTable[];
  activeTable: string | null;
  words: WordbookEntry[];
  history: HistoryWordEntry[];
  fetchedAt: string;
}

export interface WordbookUpsertItem {
  word: string;
  pos?: string;
  translation: string;
  srcLang?: string;
  dstLang?: string;
  examples?: WordbookExamplePair[];
}

export interface WordbookKeyRef {
  word: string;
  srcLang: string;
  dstLang: string;
}

export interface WordbookMutationResult {
  affectedCount: number;
  tableName?: string;
}

export interface WordbookExportResult {
  exportedCount: number;
  format: WordbookExportFormat;
  filePath: string;
}

export type ClassNoteExportFormat = 'markdown' | 'txt' | 'srt';

export interface ClassNoteSubtitleSegment {
  id: number;
  startMs: number;
  endMs: number;
  text: string;
  type: string;
}

export interface ClassNoteMarkItem {
  markId: number;
  markType: string;
  content: string;
  timestampMs: number;
  createdAtMs: number | null;
}

export interface ClassNoteRecord {
  noteId: number;
  userVoiceKey: string;
  title: string;
  subTitle: string;
  durationSec: number;
  dataTimestampMs: number | null;
  tags: string[];
  subtitles: ClassNoteSubtitleSegment[];
  rawSubtitleText: string;
  oneMinuteOverview: string;
  structuredNote: string;
  homework: string;
  mindMap: string;
  localAudioPath: string | null;
  voiceUrl: string | null;
  fileSizeBytes: number | null;
  marks: ClassNoteMarkItem[];
  createdAtMs: number | null;
  updatedAtMs: number | null;
}

export interface ClassNotesSnapshot {
  deviceSerial: string;
  notes: ClassNoteRecord[];
  fetchedAt: string;
}

export interface ClassNoteExportResult {
  format: ClassNoteExportFormat;
  filePath: string;
}

export type ReciterWordState = 0 | 1 | 2 | 3;

export interface ReciterUserStats {
  currentBookKey: string;
  dailyPlanCount: number;
  totalStudyWords: number;
  totalStudyDays: number;
  continuousStudyDays: number;
  latestStudyDate: string;
}

export interface ReciterLocalBook {
  bookKey: string;
  bookName: string;
  bookFullName: string;
  wordNumber: number;
  wordLearnedNum: number;
  wordToLearnNum: number;
  wordToReviewNum: number;
  stateCounts: {
    unlearned: number;
    reviewing: number;
    mastered: number;
    killed: number;
  };
}

export interface ReciterWordItem {
  bookKey: string;
  wordKey: string;
  word: string;
  translation: string;
  state: ReciterWordState;
}

export interface ReciterDailyRecord {
  date: string;
  studyWords: number;
}

export interface ReciterSnapshot {
  deviceSerial: string;
  userStats: ReciterUserStats | null;
  books: ReciterLocalBook[];
  activeBookKey: string | null;
  words: ReciterWordItem[];
  dailyHistory: ReciterDailyRecord[];
  fetchedAt: string;
}

export interface DeviceWifiNetwork {
  index: number;
  ssid: string;
  keyMgmt: string;
  hasPassword: boolean;
  priority: number | null;
}

export interface DeviceWifiAddRequest {
  ssid: string;
  password: string;
  priority?: number;
}

export interface ParentControlScene {
  userId: string;
  sceneId: string;
  sceneName: string;
  enabled: boolean;
  appId: string;
}

export type CleanupTargetId =
  | 'corefile'
  | 'failed-ocr'
  | 'miniapp-global-cache'
  | 'miniapp-pkg-caches';

export interface StorageCleanupTarget {
  id: CleanupTargetId;
  label: string;
  description: string;
  paths: string[];
  fileCount: number;
  totalBytes: number;
}

export interface StockConfigSnapshot {
  deviceSerial: string;
  wifiNetworks: DeviceWifiNetwork[];
  parentControls: ParentControlScene[];
  cleanupTargets: StorageCleanupTarget[];
  fetchedAt: string;
}

export interface StorageCleanupResult {
  clearedTargetIds: CleanupTargetId[];
  freedBytes: number;
  removedFiles: number;
}

export interface DevMiniappBuildRequest {
  sourceDir: string;
  appId?: string;
  appName?: string;
  version?: string;
  pushAndLaunch?: boolean;
  exportAmrPath?: string;
}

export interface DevMiniappBuildSummary {
  sourceDir: string;
  outputAmrPath: string | null;
  appId: string;
  appName: string;
  version: string;
  compiledModules: string[];
  sizeBytes: number;
  sha256: string;
  pushedToDevice: boolean;
  launchedOnDevice: boolean;
  snapshot: AppSnapshot;
}

export type ThemeMode = 'system' | 'light' | 'dark';

export interface PairedWirelessDevice {
  id: string;
  label: string;
  lastIps: string[];
  port: number;
  hostKeyPublic: string;
  hostKeyFingerprint: string | null;
  pairedAt: string;
  lastConnectedAt: string | null;
}

export interface DiscoveredWirelessDevice {
  ip: string;
  sshPort: number;
  hostKeyPublic: string;
  model: string | null;
  osVersion: string | null;
  lastSeenAt: string;
  pairedDeviceId: string | null;
}

export interface DesktopConfig {
  selectedSerial: string | null;
  customAdbPath: string | null;
  verifiedBackupDir: string | null;
  defaultBackupParentDir?: string | null;
  themeMode?: ThemeMode;
  wirelessDevices?: PairedWirelessDevice[];
}

export interface DesktopSettingsPatch {
  customAdbPath?: string | null;
  defaultBackupParentDir?: string | null;
  themeMode?: ThemeMode;
}

export interface MiniappCompanionStatus {
  appId: string;
  installed: boolean;
  version: string | null;
}

export interface AppSnapshot {
  paths: PathsSummary;
  config: DesktopConfig;
  adb: AdbToolStatus;
  devices: UsbDeviceInfo[];
  discoveredWirelessDevices: DiscoveredWirelessDevice[];
  connection: DeviceConnectionSummary;
  root: RootSessionStatus;
  backup: BackupVerificationResult | null;
  backups: BackupSummary[];
  derivedImages: DerivedImageManifest[];
  otaPackages: LocalOtaPackage[];
  agent: AgentLiveSummary;
  miniapp: MiniappCompanionStatus;
  installedApps: InstalledMiniappSummary[];
}

export interface SimulatorWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface YdopenDesktopApi {
  getSnapshot(): Promise<AppSnapshot>;
  connectDevice(): Promise<AppSnapshot>;
  provisionAdb(): Promise<AdbToolStatus>;
  selectDevice(serial: string | null): Promise<AppSnapshot>;
  pairWirelessDevice(): Promise<{ paired: PairedWirelessDevice; snapshot: AppSnapshot }>;
  connectWirelessDevice(
    deviceId: string,
    hostOverride?: string,
    portOverride?: number,
  ): Promise<AppSnapshot>;
  disconnectWirelessDevice(): Promise<AppSnapshot>;
  removeWirelessDevice(deviceId: string): Promise<AppSnapshot>;
  pickBackupParentDir(): Promise<string | null>;
  pickExistingBackupDir(): Promise<BackupVerificationResult | null>;
  listBackups(): Promise<BackupSummary[]>;
  createBackup(options: BackupScopeOptions): Promise<BackupVerificationResult>;
  deleteBackup(backupDir: string): Promise<AppSnapshot>;
  runFullBackup(targetParentDir?: string): Promise<BackupVerificationResult>;
  verifyBackupDir(backupDir: string): Promise<BackupVerificationResult>;
  onBackupProgress(listener: (event: BackupProgressEvent) => void): () => void;
  listDerivedImages(): Promise<DerivedImageManifest[]>;
  buildDerivedImage(options: BuildDerivedImageOptions): Promise<DerivedImageManifest>;
  deleteDerivedImage(imageId: string): Promise<AppSnapshot>;
  flashImageToInactiveSlot(req: FlashInactiveSlotRequest): Promise<HardPersistenceFlashResult>;
  flashHardenedSlot(options: HardPersistenceOptions): Promise<HardPersistenceFlashResult>;
  restoreStockSlot(): Promise<HardPersistenceFlashResult>;
  switchSlotAndReboot(): Promise<void>;
  confirmActiveSlot(): Promise<AppSnapshot>;
  rollbackSlotSelection(): Promise<AppSnapshot>;
  hotUpdateAgent(customBinaryPath?: string): Promise<AppSnapshot>;
  pickAndHotUpdateAgent(): Promise<{ updated: boolean; snapshot: AppSnapshot }>;
  controlService(id: string, action: ServiceAction): Promise<AppSnapshot>;
  /** 定义文件损坏时为 null。 */
  getServiceDefinition(id: string): Promise<ServiceDefinition | null>;
  saveService(id: string, request: ServiceSaveRequest): Promise<AppSnapshot>;
  deleteService(id: string): Promise<AppSnapshot>;
  /** 解除开机保护，并启动设为开机自启的自定义服务。 */
  resumeCustomServices(): Promise<AppSnapshot>;
  listLocalSshPublicKeys(): Promise<LocalSshPublicKey[]>;
  listDeviceSshKeys(): Promise<SshAuthorizedKeyEntry[]>;
  addDeviceSshKey(publicKey: string): Promise<SshAuthorizedKeyEntry[]>;
  removeDeviceSshKey(keyId: string): Promise<SshAuthorizedKeyEntry[]>;
  openSshTerminal(host: string, port?: number): Promise<void>;
  listLocalAdbPublicKeys(): Promise<LocalAdbPublicKey[]>;
  listDeviceAdbKeys(): Promise<AdbAuthorizedKeysSnapshot>;
  addDeviceAdbKey(publicKey: string): Promise<AdbAuthorizedKeysSnapshot>;
  removeDeviceAdbKey(publicKey: string): Promise<AdbAuthorizedKeysSnapshot>;
  listInstalledApps(): Promise<InstalledMiniappSummary[]>;
  pickAndInstallAmr(
    launchAfterInstall?: boolean,
  ): Promise<{ installed: boolean; fileName: string | null; snapshot: AppSnapshot }>;
  installAmrFromPath(filePath: string, launchAfterInstall?: boolean): Promise<AppSnapshot>;
  launchApp(appId: string): Promise<AppSnapshot>;
  uninstallApp(appId: string): Promise<AppSnapshot>;
  installMiniapp(): Promise<AppSnapshot>;
  launchMiniapp(): Promise<AppSnapshot>;
  uninstallMiniapp(): Promise<AppSnapshot>;
  pickMiniappSourceDir(): Promise<string | null>;
  buildDevMiniappFromSource(req: DevMiniappBuildRequest): Promise<DevMiniappBuildSummary>;
  exportDevMiniappAmr(
    req: Omit<DevMiniappBuildRequest, 'pushAndLaunch' | 'exportAmrPath'>,
  ): Promise<DevMiniappBuildSummary | null>;
  listDeviceDirectory(dirPath?: string, fullFs?: boolean): Promise<DeviceDirectoryListing>;
  createDeviceDirectory(dirPath: string, fullFs?: boolean): Promise<void>;
  renameDevicePath(fromPath: string, toPath: string, fullFs?: boolean): Promise<void>;
  deleteDevicePath(targetPath: string, fullFs?: boolean): Promise<void>;
  chmodDevicePath(
    targetPath: string,
    modeOctal: string,
    fullFs?: boolean,
    recursive?: boolean,
  ): Promise<void>;
  compressDevicePaths(
    paths: string[],
    archivePath: string,
    fullFs?: boolean,
  ): Promise<{ path: string; bytesWritten?: number }>;
  extractDeviceArchive(
    archivePath: string,
    destDir: string,
    fullFs?: boolean,
  ): Promise<{ path: string }>;
  readDeviceTextFile(remotePath: string, fullFs?: boolean): Promise<DeviceTextFileContent>;
  writeDeviceTextFile(
    remotePath: string,
    content: string,
    fullFs?: boolean,
  ): Promise<{ path: string; sizeBytes: number }>;
  uploadLocalPathsToDevice(
    localPaths: string[],
    remoteDestDir: string,
    fullFs?: boolean,
  ): Promise<FileTransferResult>;
  pickAndUploadFilesToDevice(
    remoteDestDir: string,
    mode: 'files' | 'folder',
    fullFs?: boolean,
  ): Promise<FileTransferResult | null>;
  downloadDevicePath(
    remotePath: string,
    kind: DeviceFileKind,
    fullFs?: boolean,
  ): Promise<FileTransferResult | null>;
  exportDevicePathsToFolder(
    items: Array<{ path: string; kind: 'file' | 'dir' }>,
    fullFs?: boolean,
  ): Promise<FileTransferResult | null>;
  listPhotos(sourceId?: PhotoAlbumSourceId): Promise<PhotoAlbumListing>;
  pickAndImportPhotos(sourceId?: PhotoAlbumSourceId): Promise<PhotoImportResult | null>;
  importLocalPhotos(
    localPaths: string[],
    sourceId?: PhotoAlbumSourceId,
  ): Promise<PhotoImportResult>;
  exportPhotos(remotePaths: string[]): Promise<PhotoExportResult | null>;
  deletePhotos(remotePaths: string[]): Promise<PhotoDeleteResult>;
  copyPhotoToClipboard(remotePath: string): Promise<void>;
  loadWordbookSnapshot(preferredTable?: string): Promise<WordbookSnapshot>;
  upsertWordbookEntries(
    tableName: string,
    items: WordbookUpsertItem[],
  ): Promise<WordbookMutationResult>;
  deleteWordbookEntries(
    tableName: string,
    keys: WordbookKeyRef[],
  ): Promise<WordbookMutationResult>;
  deleteHistoryEntries(keys: WordbookKeyRef[]): Promise<WordbookMutationResult>;
  exportWordbookEntries(
    tab: WordbookDatasetTab,
    format: WordbookExportFormat,
    entries: Array<WordbookEntry | HistoryWordEntry>,
  ): Promise<WordbookExportResult | null>;
  pickAndParseWordbookImportFile(): Promise<{
    fileName: string;
    items: WordbookUpsertItem[];
  } | null>;
  loadClassNotesSnapshot(): Promise<ClassNotesSnapshot>;
  exportClassNote(
    note: ClassNoteRecord,
    format: ClassNoteExportFormat,
  ): Promise<ClassNoteExportResult | null>;
  exportClassNoteAudio(req: {
    localAudioPath?: string | null;
    voiceUrl?: string | null;
    suggestedTitle: string;
  }): Promise<string | null>;
  deleteClassNote(noteId: number): Promise<void>;
  loadReciterSnapshot(preferredBookKey?: string): Promise<ReciterSnapshot>;
  exportReciterWords(
    bookName: string,
    format: WordbookExportFormat,
    words: ReciterWordItem[],
  ): Promise<WordbookExportResult | null>;
  loadStockConfigSnapshot(): Promise<StockConfigSnapshot>;
  addDeviceWifiNetwork(req: DeviceWifiAddRequest): Promise<StockConfigSnapshot>;
  removeDeviceWifiNetwork(index: number): Promise<StockConfigSnapshot>;
  setParentControlScene(
    userId: string,
    sceneId: string,
    enabled: boolean,
  ): Promise<StockConfigSnapshot>;
  runStorageCleanup(targetIds: CleanupTargetId[]): Promise<{
    result: StorageCleanupResult;
    snapshot: StockConfigSnapshot;
  }>;
  captureScreenshot(): Promise<ScreenshotCaptureResult>;
  openScreenSimulator(): Promise<void>;
  closeScreenSimulator(): Promise<void>;
  setSimulatorAlwaysOnTop(alwaysOnTop: boolean): Promise<boolean>;
  getSimulatorBounds(): Promise<SimulatorWindowBounds | null>;
  setSimulatorBounds(bounds: SimulatorWindowBounds): void;
  nudgeSimulatorSize(deltaPx: number | 'reset'): Promise<void>;
  startScreenStream(): Promise<void>;
  stopScreenStream(): Promise<void>;
  onScreenStreamPacket(listener: (packet: ScreenStreamPacket) => void): () => void;
  onScreenStreamError(listener: (message: string) => void): () => void;
  sendScreenInput(req: ScreenInputRequest): Promise<ScreenInputResponse>;
  copyScreenshotToClipboard(pngBase64: string): Promise<void>;
  saveScreenshotPng(pngBase64: string, suggestedName?: string): Promise<string | null>;
  readDeviceLog(req: DeviceLogReadRequest): Promise<DeviceLogReadResult>;
  clearDeviceLog(source: ClearableDeviceLogSource): Promise<DeviceLogReadResult>;
  exportDeviceLog(content: string, suggestedName: string): Promise<string | null>;
  rebootDevice(): Promise<void>;
  updateSettings(patch: DesktopSettingsPatch): Promise<AppSnapshot>;
  pickCustomAdbBinary(): Promise<string | null>;
  openPathInFinder(targetPath: string): Promise<void>;
  getPathForDroppedFile(file: unknown): string;
  pickOtaPackageFiles(): Promise<string[]>;
  inspectOtaPackages(
    packagePaths: string[],
    baseBackupDir?: string,
  ): Promise<OtaInspectReport>;
  synthesizeOtaGoldenStock(params: {
    baseBackupDir?: string;
    packagePaths: string[];
    label?: string;
  }): Promise<{ result: OtaSynthesisResult; snapshot: AppSnapshot }>;
  /** 由词典笔原厂服务查询更新；`null` 仅表示当前未查到，不代表已是最新。 */
  checkOtaUpdate(): Promise<OtaPackageOfferSummary | null>;
  /** 下载最近一次查询到的更新包，`confirmedHost` 为用户确认过的域名。 */
  downloadOtaUpdate(params: {
    confirmedHost: string;
    baseBackupDir?: string;
  }): Promise<OtaDownloadResult>;
  cancelOtaDownload(): Promise<void>;
  /** 删除一个已下载或未下完的更新包，只接受 `otaPackages` 中的文件名。 */
  deleteOtaPackage(fileName: string): Promise<AppSnapshot>;
  onOtaDownloadProgress(listener: (event: OtaDownloadProgressEvent) => void): () => void;
  onOtaSynthesisProgress(listener: (event: OtaSynthesisProgressEvent) => void): () => void;
  onHardPersistenceProgress(listener: (event: HardPersistenceProgressEvent) => void): () => void;
}
