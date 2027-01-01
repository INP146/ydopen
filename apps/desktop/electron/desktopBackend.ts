import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  YDOPEN_BUNDLED_AGENT_VERSION,
  YDOPEN_BUNDLED_MINIAPP_VERSION,
  YDOPEN_PROTOCOL_EPOCH,
  SERVICE_APP_GUARD,
  SERVICE_SSH,
  SERVICE_USB_ADB,
  type ServiceAction,
  type ServiceDefinition,
  type ServiceLogSource,
  type ServiceSaveRequest,
  type AdbAuthorizedKeysSnapshot,
  type AdbToolStatus,
  type AgentLiveSummary,
  type AppSnapshot,
  type BackupProgressEvent,
  type BackupScopeOptions,
  type BackupSummary,
  type BackupVerificationResult,
  type BuildDerivedImageOptions,
  type ClassNotesSnapshot,
  type CleanupTargetId,
  type ClearableDeviceLogSource,
  type DerivedImageManifest,
  type DesktopSettingsPatch,
  type DevMiniappBuildRequest,
  type DevMiniappBuildSummary,
  type DeviceConnectionSummary,
  type DeviceDirectoryListing,
  type DeviceFileKind,
  type DeviceLogReadRequest,
  type DeviceLogReadResult,
  type DeviceSystemOverview,
  type DeviceTextFileContent,
  type DeviceWifiAddRequest,
  type FileTransferResult,
  type FlashInactiveSlotRequest,
  type HardPersistenceFlashResult,
  type HardPersistenceOptions,
  type HardPersistenceProgressEvent,
  type HistoryWordEntry,
  type InstalledMiniappSummary,
  type LocalAdbPublicKey,
  type LocalSshPublicKey,
  type MiniappCompanionStatus,
  type OtaDownloadProgressEvent,
  type OtaDownloadResult,
  type OtaInspectReport,
  type OtaPackageOffer,
  type OtaPackageOfferSummary,
  type OtaSynthesisProgressEvent,
  type OtaSynthesisResult,
  type PairedWirelessDevice,
  type PathsSummary,
  type PhotoAlbumListing,
  type PhotoAlbumSourceId,
  type PhotoAlbumSourceSummary,
  type PhotoDeleteResult,
  type PhotoExportResult,
  type PhotoImportResult,
  type PreRootDeviceProbe,
  type ReciterSnapshot,
  type RootSessionStatus,
  type ScreenInputRequest,
  type ScreenInputResponse,
  type ScreenStreamPacket,
  type ScreenshotCaptureResult,
  type SshAuthorizedKeyEntry,
  type StockConfigSnapshot,
  type StorageCleanupResult,
  type StorageCleanupTarget,
  type UsbDeviceInfo,
  type WordbookKeyRef,
  type WordbookMutationResult,
  type WordbookSnapshot,
  type WordbookUpsertItem,
} from '../shared/ipc.js';
import type { SlotSuffix } from '../shared/partitions.js';
import { AdbClient } from './adbClient.js';
import {
  buildAdbEnv,
  checkAdbToolStatus,
  ensureHostAdbPublicKey,
  provisionAdbTool,
} from './adbProvisioner.js';
import { AGENT_REMOTE_PORT, UsbAgentClient } from './agentClient.js';
import { SshLocalForwardTunnel, ensureTunnelKeyPair } from './sshTunnelService.js';
import { WirelessDiscoveryListener } from './wirelessDiscovery.js';
import {
  deleteBackupDirectory,
  findVerifiedGoldenStockBackup,
  listBackupSummaries,
  runFullStockBackup,
  runSelectableBackup,
  verifyBackupDirectory,
} from './backupService.js';
import {
  deleteLocalOtaPackage,
  downloadOtaPackage,
  listLocalOtaPackages,
  summarizeOtaPackageOffer,
} from './otaDownloadService.js';
import {
  inspectLocalOtaPackages,
  synthesizeOtaGoldenStockBackup,
} from './otaUpgradeService.js';
import {
  PHOTO_ALBUM_SOURCES,
  assertAllowedPhotoRemotePath,
  buildSafeImportPhotoName,
  collectPhotosFromSource,
  getPhotoAlbumSource,
  guessImageMimeType,
} from './photoAlbumService.js';
import {
  HISTORY_DB_REMOTE_PATH,
  WORDBOOK_DB_REMOTE_PATH,
  assertValidWordbookTableName,
  buildHistoryDeleteSql,
  buildWordbookDeleteSql,
  buildWordbookUpsertSql,
  readHistoryDatabase,
  readWordbookDatabase,
} from './wordbookService.js';
import {
  CLASSNOTE_DB_REMOTE_PATH,
  buildDeleteClassNoteSql,
  readClassNoteDatabase,
} from './classNoteService.js';
import { RECITER_DB_REMOTE_PATH, readReciterDatabase } from './reciterService.js';
import {
  CLEANUP_TARGET_DEFINITIONS,
  PARENT_CONTROL_DB_PATH,
  WPA_SUPPLICANT_CONF_PATH,
  addNetworkToWpaSupplicantConf,
  buildSetParentControlSql,
  parseWpaSupplicantConf,
  readParentControlDatabase,
  removeNetworkFromWpaSupplicantConf,
} from './stockConfigService.js';
import { readDesktopConfig, updateDesktopConfig } from './configStore.js';
import {
  classifyDeviceConnectionMode,
  probeDevicePreRoot,
  probeLiveDevice,
} from './deviceProbe.js';
import {
  MAX_TEXT_EDIT_BYTES,
  assertNotBinaryBuffer,
  buildLocalUploadPlan,
  downloadDirectoryTreeViaAgent,
  isWritableDevicePath,
  listDeviceDirectoryViaAdb,
  normalizeOctalMode,
  normalizeRemoteDevicePath,
  shellQuotePosix,
  uploadPlanViaAdb,
  uploadPlanViaAgent,
} from './fileManagerService.js';
import { buildMiniappAmrFromSource } from './miniappBuilder.js';
import {
  buildDerivedModImage,
  deleteDerivedImageDirectory,
  flashHardenedInactiveSlot,
  flashSystemImageToInactiveSlot,
  hotUpdateAgentOnDevice,
  listDerivedImages,
  restoreStockInactiveSlot,
  switchToOtherSlotAndReboot,
} from './hardPersistenceService.js';
import {
  MINIAPP_PKG_ROOT,
  YDOPEN_MINIAPP_ID,
  assertMiniappCliSuccess,
  assertSafeMiniappId,
  assertValidAmrArchive,
  detectImageMimeFromBuffer,
  installCompanionMiniapp,
  installMiniappAmrViaAdb,
  launchCompanionMiniapp,
  launchMiniappByIdViaAdb,
  listInstalledMiniappsViaAdb,
  probeAppGuardViaAdb,
  resolveCompanionMiniappAmr,
  resolveManifestIconCandidates,
  setAppGuardViaAdb,
  uninstallCompanionMiniapp,
  uninstallMiniappByIdViaAdb,
} from './miniappService.js';
import { ensureYdopenDirs } from './paths.js';
import {
  launchHostSshTerminal,
  parsePngDimensions,
  parseSshPublicKeyLine,
  scanLocalAdbPublicKeys,
  scanLocalSshPublicKeys,
} from './toolboxUtils.js';

const DISCONNECTED_AGENT: AgentLiveSummary = {
  reachable: false,
  version: null,
  protocolEpoch: null,
  runningFrom: null,
  recipeId: null,
  recipeRev: null,
  pid: null,
  uptimeSec: null,
  services: [],
  customServicesPaused: null,
  access: null,
  appsCount: 0,
};

/** 自定义服务只存在于 Agent 中，没有直接读写文件的 ADB 备用通道。 */
function isServiceLog(source: string): source is ServiceLogSource {
  return source.startsWith('service:');
}

export class DesktopBackend {
  readonly paths: PathsSummary;
  private cachedBackupCheck: { dir: string; result: BackupVerificationResult } | null = null;
  private pendingOtaOffer: OtaPackageOffer | null = null;
  private otaDownloadAbort: AbortController | null = null;
  private cachedAgentTunnel: {
    client: AdbClient;
    serial: string;
    localPort: number;
  } | null = null;
  private activeWirelessSession: {
    deviceId: string;
    host: string;
    port: number;
    tunnel: SshLocalForwardTunnel;
  } | null = null;
  private readonly wirelessDiscovery = new WirelessDiscoveryListener();

  constructor(paths: PathsSummary) {
    this.paths = paths;
    ensureYdopenDirs(this.paths);
    this.wirelessDiscovery.start();
  }

  private getActiveWirelessSession(): {
    deviceId: string;
    host: string;
    port: number;
    tunnel: SshLocalForwardTunnel;
    agentClient: UsbAgentClient;
  } | null {
    const session = this.activeWirelessSession;
    if (!session) {
      return null;
    }
    if (!session.tunnel.isAlive()) {
      this.activeWirelessSession = null;
      return null;
    }
    return {
      ...session,
      agentClient: UsbAgentClient.forLocalPort(session.tunnel.localPort, session.deviceId),
    };
  }

  private async closeWirelessSession(): Promise<void> {
    const session = this.activeWirelessSession;
    this.activeWirelessSession = null;
    if (session) {
      await session.tunnel.close().catch(() => undefined);
    }
  }

  private async withFastAgentClient<T>(fn: (agentClient: UsbAgentClient) => Promise<T>): Promise<T> {
    const wireless = this.getActiveWirelessSession();
    if (wireless) {
      try {
        return await fn(wireless.agentClient);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('不支持') ||
          msg.includes('缺少') ||
          msg.includes('帧缓冲') ||
          msg.includes('输入') ||
          msg.startsWith('HTTP ')
        ) {
          throw err;
        }
        if (!wireless.tunnel.isAlive()) {
          this.activeWirelessSession = null;
        }
        throw err;
      }
    }

    const cached = this.cachedAgentTunnel;
    if (cached) {
      try {
        const fastClient = new UsbAgentClient(
          cached.client,
          cached.serial,
          cached.localPort,
        );
        return await fn(fastClient);
      } catch (err) {
        // Business/HTTP errors from a live Agent (e.g. 400/404 message) should surface directly;
        // network/socket errors invalidate the cached tunnel and re-probe ADB once below.
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('不支持') ||
          msg.includes('缺少') ||
          msg.includes('帧缓冲') ||
          msg.includes('输入') ||
          msg.startsWith('HTTP ')
        ) {
          throw err;
        }
        this.cachedAgentTunnel = null;
      }
    }

    const { client, serial } = await this.requireReadyDevice();
    const freshAgent = new UsbAgentClient(client, serial);
    const localPort = await freshAgent.ensureForwardedPort();
    this.cachedAgentTunnel = {
      client,
      serial,
      localPort,
    };
    return fn(freshAgent);
  }

  private async requireAgentSession(): Promise<
    | {
        transport: 'usb';
        client: AdbClient;
        serial: string;
        agentClient: UsbAgentClient;
      }
    | {
        transport: 'wireless';
        client: null;
        serial: string;
        agentClient: UsbAgentClient;
      }
  > {
    const wireless = this.getActiveWirelessSession();
    if (wireless) {
      return {
        transport: 'wireless',
        client: null,
        serial: wireless.deviceId,
        agentClient: wireless.agentClient,
      };
    }
    const { client, serial } = await this.requireReadyDevice();
    return {
      transport: 'usb',
      client,
      serial,
      agentClient: new UsbAgentClient(client, serial),
    };
  }

  private async probeLiveAgent(agentClient: UsbAgentClient): Promise<{
    agent: AgentLiveSummary;
    miniapp: MiniappCompanionStatus;
    installedApps: InstalledMiniappSummary[];
    overview: DeviceSystemOverview | null;
    rootAuthenticated: boolean;
  }> {
    const [health, agentSys, serviceList, access, appsRes] = await Promise.all([
      agentClient.getHealth(),
      agentClient.getSystemStatus(),
      agentClient.listServices().catch(() => ({ services: [], customPaused: null })),
      agentClient.getAccess().catch(() => null),
      agentClient.listApps(),
    ]);
    const { services } = serviceList;
    const installedApps: InstalledMiniappSummary[] = appsRes.apps.map((a) => {
      const supportUninstall = a.supportUninstall ?? a.appId.startsWith('8009');
      return {
        appId: a.appId,
        appName: a.appName,
        version: a.version,
        supportUninstall,
        isSystemApp: a.isSystemApp ?? !supportUninstall,
        isCompanion: a.appId === YDOPEN_MINIAPP_ID,
      };
    });
    const foundMiniapp = installedApps.find((a) => a.appId === YDOPEN_MINIAPP_ID);
    const miniapp: MiniappCompanionStatus = foundMiniapp
      ? {
          appId: YDOPEN_MINIAPP_ID,
          installed: true,
          version: foundMiniapp.version,
        }
      : {
          appId: YDOPEN_MINIAPP_ID,
          installed: false,
          version: null,
        };
    const agent: AgentLiveSummary = {
      reachable: Boolean(health.ok),
      version: health.version,
      protocolEpoch: health.protocolEpoch ?? null,
      runningFrom: health.runningFrom ?? null,
      recipeId: health.recipeId ?? null,
      recipeRev: health.recipeRev ?? null,
      pid: health.pid,
      uptimeSec: health.uptimeSec,
      services,
      customServicesPaused: serviceList.customPaused ?? null,
      access,
      appsCount: installedApps.length,
    };

    let overview: DeviceSystemOverview | null = null;
    if (agentSys.activeSlot === '_a' || agentSys.activeSlot === '_b') {
      const activeSlot: SlotSuffix = agentSys.activeSlot;
      const inactiveSlot: SlotSuffix = activeSlot === '_a' ? '_b' : '_a';
      const fallbackInactiveDev =
        inactiveSlot === '_a' ? '/dev/mmcblk0p12' : '/dev/mmcblk0p13';
      overview = {
        hardwareModel: agentSys.hardwareModel,
        osVersion: agentSys.osVersion,
        buildTime: agentSys.buildTime ?? null,
        activeSlot,
        activeRootDev: agentSys.activeRootDev,
        inactiveSlot,
        inactiveRootDev: agentSys.inactiveRootDev || fallbackInactiveDev,
        activeSlotHardened: agentSys.activeSlotHardened ?? true,
        inactiveSlotHardened: agentSys.inactiveSlotHardened ?? null,
        inactiveSlotRecipeId: agentSys.inactiveSlotRecipeId ?? null,
        inactiveSlotRecipeRev: agentSys.inactiveSlotRecipeRev ?? null,
        otaDisabled: agentSys.otaDisabled,
        abState: agentSys.abState,
        erofsBlockSize: agentSys.erofsBlockSize ?? 4096,
        erofsBlocks: agentSys.erofsBlocks ?? 0,
        erofsImageBytes: agentSys.erofsImageBytes ?? 0,
        totalMemMb: Math.round(agentSys.memory.totalKb / 1024),
        availableMemMb: Math.round(agentSys.memory.availableKb / 1024),
        totalUserdiskBytes: agentSys.userdisk.totalBytes,
        freeUserdiskBytes: agentSys.userdisk.freeBytes,
        cpuUsagePercent: agentSys.cpu?.usagePercent ?? null,
        cpuCores: agentSys.cpu?.cores,
        loadAvg: agentSys.loadAvg
          ? [agentSys.loadAvg.one, agentSys.loadAvg.five, agentSys.loadAvg.fifteen]
          : null,
        release: health.recipeId
          ? {
              schema: 2,
              recipeId: health.recipeId,
              recipeRev: health.recipeRev ?? null,
              osVersion: agentSys.osVersion,
              baseBackupId: null,
              bakedAgentVersion: null,
              builtAt: null,
            }
          : null,
      };
    }

    return {
      agent,
      miniapp,
      installedApps,
      overview,
      rootAuthenticated: services.some((s) => s.id === SERVICE_USB_ADB && s.state === 'running'),
    };
  }

  private syncPairedWirelessMetadata(
    deviceId: string,
    info: {
      label?: string;
      wifiIps?: string[];
      port?: number;
      hostKeyPublic?: string | null;
      hostKeyFingerprint?: string | null;
      connectedNow?: boolean;
    },
  ): void {
    const config = readDesktopConfig(this.paths);
    const existing = config.wirelessDevices ?? [];
    const idx = existing.findIndex((d) => d.id === deviceId);
    if (idx === -1) return;
    const prev = existing[idx]!;
    const incomingIps = (info.wifiIps ?? []).map((ip) => ip.trim()).filter(Boolean);
    const mergedIps = Array.from(new Set([...incomingIps, ...prev.lastIps]));
    const updated: PairedWirelessDevice = {
      ...prev,
      label: info.label?.trim() || prev.label,
      lastIps: mergedIps,
      port: info.port && info.port > 0 ? info.port : prev.port,
      hostKeyPublic: info.hostKeyPublic?.trim() || prev.hostKeyPublic,
      hostKeyFingerprint: info.hostKeyFingerprint?.trim() || prev.hostKeyFingerprint,
      lastConnectedAt: info.connectedNow ? new Date().toISOString() : prev.lastConnectedAt,
    };
    const nextList = [...existing];
    nextList[idx] = updated;
    updateDesktopConfig(this.paths, { wirelessDevices: nextList });
  }

  private resolveActiveSerial(
    devices: UsbDeviceInfo[],
    configuredSerial: string | null,
  ): string | null {
    const ready = devices.filter((d) => d.state === 'device');
    if (configuredSerial && ready.some((d) => d.serial === configuredSerial)) {
      return configuredSerial;
    }
    if (ready.length === 1 && ready[0]) {
      return ready[0].serial;
    }
    return null;
  }

  private resolveDisplayDevice(
    devices: UsbDeviceInfo[],
    configuredSerial: string | null,
  ): UsbDeviceInfo | null {
    const readySerial = this.resolveActiveSerial(devices, configuredSerial);
    if (readySerial) {
      return devices.find((d) => d.serial === readySerial) ?? null;
    }
    if (configuredSerial) {
      const configured = devices.find((d) => d.serial === configuredSerial);
      if (configured) return configured;
    }
    return devices.length === 1 ? (devices[0] ?? null) : null;
  }

  private async requireReadyDevice(): Promise<{
    client: AdbClient;
    serial: string;
    adbPath: string;
  }> {
    const config = readDesktopConfig(this.paths);
    const adbStatus = await provisionAdbTool(this.paths, config.customAdbPath);
    const client = new AdbClient(
      adbStatus.adbPath,
      buildAdbEnv(process.env, process.platform, this.paths.adbDir),
    );
    const devices = await client.listDevices();
    const activeSerial = this.resolveActiveSerial(devices, config.selectedSerial);
    if (!activeSerial) {
      if (this.getActiveWirelessSession()) {
        throw new Error('当前处于无线连接模式，此操作仅支持通过 USB 数据线执行，请插上数据线后重试。');
      }
      throw new Error('当前没有已连接且就绪的设备；若连接了多台设备，请先选择目标序列号。');
    }
    return { client, serial: activeSerial, adbPath: adbStatus.adbPath };
  }

  private async ensureHostAdbKeyLineSafe(adbPath: string): Promise<string | undefined> {
    try {
      const pair = await ensureHostAdbPublicKey(adbPath, this.paths.adbDir);
      return pair.publicKeyLine;
    } catch {
      return undefined;
    }
  }

  /** 制作镜像专用：公钥会固化进只读槽作救援保底，拿不到就中止，不静默降级。 */
  private async requireHostAdbKeyLine(adbPath: string): Promise<string> {
    try {
      return (await ensureHostAdbPublicKey(adbPath, this.paths.adbDir)).publicKeyLine;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `无法读取或生成本机 ADB 公钥，已中止制作镜像（缺少它，清空 /userdisk 后将无法通过 USB ADB 救援）：${reason}`,
        { cause: error },
      );
    }
  }

  async provisionAdb(): Promise<AdbToolStatus> {
    const config = readDesktopConfig(this.paths);
    return provisionAdbTool(this.paths, config.customAdbPath);
  }

  /**
   * Side-effect-free snapshot of host libraries and connected device status.
   * Prefers loopback `ydopen-agent` (`127.0.0.1:19461`) first; when unreachable and not yet
   * root-authenticated, inspects `/Version` and `/etc/ydopen-release` strictly via read-only `adb pull`.
   */
  async getSnapshot(): Promise<AppSnapshot> {
    ensureYdopenDirs(this.paths);
    let config = readDesktopConfig(this.paths);
    const adb = await checkAdbToolStatus(this.paths, config.customAdbPath);

    let devices: UsbDeviceInfo[] = [];
    let displayDevice: UsbDeviceInfo | null = null;
    let preRoot: PreRootDeviceProbe | null = null;
    let root: RootSessionStatus = {
      connected: false,
      authenticated: false,
      identity: null,
      overview: null,
    };
    let agent: AgentLiveSummary = { ...DISCONNECTED_AGENT };
    let miniapp: MiniappCompanionStatus = {
      appId: YDOPEN_MINIAPP_ID,
      installed: false,
      version: null,
    };
    let installedApps: InstalledMiniappSummary[] = [];

    if (adb.ready) {
      const client = new AdbClient(
        adb.adbPath,
        buildAdbEnv(process.env, process.platform, this.paths.adbDir),
      );
      try {
        devices = await client.listDevices();
        const activeSerial = this.resolveActiveSerial(devices, config.selectedSerial);
        if (activeSerial && activeSerial !== config.selectedSerial) {
          config = updateDesktopConfig(this.paths, { selectedSerial: activeSerial });
        }
        displayDevice = this.resolveDisplayDevice(devices, config.selectedSerial);

        if (activeSerial) {
          // Wired USB takes precedence over any existing wireless tunnel.
          if (this.activeWirelessSession) {
            await this.closeWirelessSession();
          }
          root.connected = true;

          // 1. Always try loopback ydopen-agent first (fast, root-capable, works even with custom adbd password).
          try {
            const agentClient = new UsbAgentClient(client, activeSerial);
            const live = await this.probeLiveAgent(agentClient);
            agent = live.agent;
            miniapp = live.miniapp;
            installedApps = live.installedApps;
            root.overview = live.overview;
            if (live.rootAuthenticated) {
              root.authenticated = true;
              root.identity = 'uid=0(root)';
            }
            if (agent.reachable && agent.access) {
              this.syncPairedWirelessMetadata(activeSerial, {
                label: root.overview?.hardwareModel,
                wifiIps: agent.access.ssh.wifiIps,
                port: agent.access.ssh.port,
                hostKeyPublic: agent.access.ssh.hostKeyPublic,
                hostKeyFingerprint: agent.access.ssh.hostKeyFingerprint,
              });
              config = readDesktopConfig(this.paths);
            }
          } catch {
            agent = { ...DISCONNECTED_AGENT };
          }

          // 2. When Agent is unreachable, check existing root shell or run read-only pre-root adb pull probe.
          if (!agent.reachable) {
            const identity = await client.identity(activeSerial);
            const isRoot = identity.includes('uid=0(root)');
            root.authenticated = isRoot;
            root.identity = identity || null;

            if (isRoot) {
              try {
                const [probed, adbApps, adbGuard] = await Promise.all([
                  probeLiveDevice(client, activeSerial),
                  listInstalledMiniappsViaAdb(client, activeSerial).catch(() => []),
                  probeAppGuardViaAdb(client, activeSerial).catch(() => null),
                ]);
                root.overview = probed.overview;
                installedApps = adbApps;
                agent.services = adbGuard ? [adbGuard] : [];
                const foundCompanion = installedApps.find((a) => a.appId === YDOPEN_MINIAPP_ID);
                if (foundCompanion) {
                  miniapp = {
                    appId: YDOPEN_MINIAPP_ID,
                    installed: true,
                    version: foundCompanion.version || YDOPEN_BUNDLED_MINIAPP_VERSION,
                  };
                }
              } catch (err) {
                root.error = err instanceof Error ? err.message : String(err);
              }
            } else {
              preRoot = await probeDevicePreRoot(client, activeSerial).catch((err) => {
                root.error = err instanceof Error ? err.message : String(err);
                return null;
              });
            }
          }
        }
      } catch (err) {
        root.error = err instanceof Error ? err.message : String(err);
      }
    }

    let wirelessActive: {
      deviceId: string;
      host: string;
      port: number;
    } | null = null;

    if (!displayDevice) {
      const wireless = this.getActiveWirelessSession();
      if (wireless) {
        try {
          const live = await this.probeLiveAgent(wireless.agentClient);
          agent = live.agent;
          miniapp = live.miniapp;
          installedApps = live.installedApps;
          root.overview = live.overview;
          root.connected = true;
          root.authenticated = true;
          root.identity = 'uid=0(root)';
          wirelessActive = {
            deviceId: wireless.deviceId,
            host: wireless.host,
            port: wireless.port,
          };
          if (agent.reachable && agent.access) {
            this.syncPairedWirelessMetadata(wireless.deviceId, {
              label: root.overview?.hardwareModel,
              wifiIps: [wireless.host, ...agent.access.ssh.wifiIps],
              port: wireless.port,
              hostKeyPublic: agent.access.ssh.hostKeyPublic,
              hostKeyFingerprint: agent.access.ssh.hostKeyFingerprint,
            });
            config = readDesktopConfig(this.paths);
          }
        } catch {
          await this.closeWirelessSession();
          agent = { ...DISCONNECTED_AGENT };
        }
      }
    }

    const backups = this.collectAllBackupSummaries(config);
    if (!config.verifiedBackupDir) {
      const autoGolden = backups.find((b) => b.isGoldenStock);
      if (autoGolden) {
        config = updateDesktopConfig(this.paths, { verifiedBackupDir: autoGolden.backupDir });
      }
    }

    let backup: BackupVerificationResult | null = null;
    if (config.verifiedBackupDir) {
      if (this.cachedBackupCheck?.dir === config.verifiedBackupDir) {
        backup = this.cachedBackupCheck.result;
      } else {
        backup = await verifyBackupDirectory(config.verifiedBackupDir);
        this.cachedBackupCheck = { dir: config.verifiedBackupDir, result: backup };
      }
    }

    const derivedImages = listDerivedImages(this.paths.imagesDir);
    const discoveredWirelessDevices = this.wirelessDiscovery.listActive(
      config.wirelessDevices ?? [],
    );
    for (const disc of discoveredWirelessDevices) {
      if (disc.pairedDeviceId) {
        const paired = (config.wirelessDevices ?? []).find((d) => d.id === disc.pairedDeviceId);
        if (paired && paired.lastIps[0] !== disc.ip) {
          this.syncPairedWirelessMetadata(disc.pairedDeviceId, {
            wifiIps: [disc.ip],
            port: disc.sshPort,
          });
          config = readDesktopConfig(this.paths);
        }
      }
    }

    const mode = wirelessActive && agent.reachable
      ? 'agent-online'
      : classifyDeviceConnectionMode({
          adbReady: adb.ready,
          device: displayDevice,
          agentReachable: agent.reachable,
          rootAuthenticated: root.authenticated,
          overview: root.overview,
          preRoot,
        });
    const transport = wirelessActive && agent.reachable
      ? 'wireless'
      : displayDevice
        ? 'usb'
        : 'none';
    const connection: DeviceConnectionSummary = {
      mode,
      transport,
      serial: wirelessActive?.deviceId ?? displayDevice?.serial ?? null,
      adbState: wirelessActive ? null : (displayDevice?.state ?? null),
      wirelessHost: wirelessActive?.host ?? null,
      wirelessPort: wirelessActive?.port ?? null,
      wirelessDeviceId: wirelessActive?.deviceId ?? null,
      preRoot,
      agentNeedsHotSync:
        transport === 'usb' &&
        agent.reachable &&
        (agent.runningFrom === 'rootfs-fallback' ||
          agent.protocolEpoch !== YDOPEN_PROTOCOL_EPOCH ||
          agent.version !== YDOPEN_BUNDLED_AGENT_VERSION),
      miniappNeedsSync:
        miniapp.installed && miniapp.version !== YDOPEN_BUNDLED_MINIAPP_VERSION,
      standbySlotNeedsSync: Boolean(
        root.overview?.activeSlotHardened && root.overview.inactiveSlotHardened === false,
      ),
    };

    return {
      paths: this.paths,
      config,
      adb,
      devices,
      discoveredWirelessDevices,
      connection,
      root,
      backup,
      backups,
      derivedImages,
      otaPackages: listLocalOtaPackages(this.paths.otaPackagesDir),
      agent,
      miniapp,
      installedApps,
    };
  }

  /**
   * USB entry flow for the Desktop Toolbox UI:
   * - Provisions `adb` if missing;
   * - Returns `getSnapshot()` (probing `ydopen-agent`, `uid=0` ADB root / `ydopen-adbd` root, or read-only `adb pull`).
   */
  async connectDevice(): Promise<AppSnapshot> {
    const config = readDesktopConfig(this.paths);
    await provisionAdbTool(this.paths, config.customAdbPath).catch(() => undefined);
    return this.getSnapshot();
  }

  async selectDevice(serial: string | null): Promise<AppSnapshot> {
    updateDesktopConfig(this.paths, { selectedSerial: serial });
    this.cachedAgentTunnel = null;
    return this.getSnapshot();
  }

  /**
   * Pairs the currently USB-connected device for wireless OpenSSH local-forward tunneling:
   * - Generates or reuses `$YDOPEN_HOME/ssh/tunnel_ed25519`
   * - Installs the restricted `permitopen="127.0.0.1:19461"` key into device `authorized_keys`
   * - Pins the device's OpenSSH host public key and latest Wi-Fi IP into `config.json`
   */
  async pairWirelessDevice(): Promise<{ paired: PairedWirelessDevice; snapshot: AppSnapshot }> {
    const { client, serial } = await this.requireReadyDevice();
    const agentClient = new UsbAgentClient(client, serial);
    await agentClient.getHealth().catch(() => {
      throw new Error('无线配对要求设备端 ydopen-agent 在线；请确认设备已完成硬化并正常运行。');
    });

    const [sys, { services }] = await Promise.all([
      agentClient.getSystemStatus(),
      agentClient.listServices(),
    ]);
    // 无线连接依赖 OpenSSH，没在运行时一并启动并设为开机自启。
    if (services.find((s) => s.id === SERVICE_SSH)?.state !== 'running') {
      await agentClient.controlService(SERVICE_SSH, 'enable');
      await agentClient.controlService(SERVICE_SSH, 'start');
    }
    const { ssh } = await agentClient.getAccess();
    const hostKeyPublic = ssh.hostKeyPublic?.trim();
    if (!hostKeyPublic) {
      throw new Error(
        '当前设备运行的 ydopen-agent 尚未返回 SSH 主机公钥原文。请先点击顶栏「Agent 秒级热更」升级设备端后台后再配对无线连接。',
      );
    }

    const keyPair = ensureTunnelKeyPair(this.paths.sshDir);
    await agentClient.addSshKey(keyPair.authorizedKeyLine);

    const config = readDesktopConfig(this.paths);
    const existingList = config.wirelessDevices ?? [];
    const prev = existingList.find((d) => d.id === serial);
    const nowIso = new Date().toISOString();
    const mergedIps = Array.from(
      new Set([...(ssh.wifiIps ?? []), ...(prev?.lastIps ?? [])].map((ip) => ip.trim()).filter(Boolean)),
    );
    const paired: PairedWirelessDevice = {
      id: serial,
      label: sys.hardwareModel?.trim() || prev?.label || serial,
      lastIps: mergedIps,
      port: ssh.port || prev?.port || 22,
      hostKeyPublic,
      hostKeyFingerprint: ssh.hostKeyFingerprint ?? prev?.hostKeyFingerprint ?? null,
      pairedAt: prev?.pairedAt ?? nowIso,
      lastConnectedAt: prev?.lastConnectedAt ?? null,
    };
    const nextList = [...existingList.filter((d) => d.id !== serial), paired];
    updateDesktopConfig(this.paths, { wirelessDevices: nextList });

    const snapshot = await this.getSnapshot();
    return { paired, snapshot };
  }

  async connectWirelessDevice(
    deviceId: string,
    hostOverride?: string,
    portOverride?: number,
  ): Promise<AppSnapshot> {
    const config = readDesktopConfig(this.paths);
    const record = (config.wirelessDevices ?? []).find((d) => d.id === deviceId);
    if (!record) {
      throw new Error('未找到该无线设备的配对记录，请先通过 USB 连接设备完成无线配对。');
    }
    const host = (hostOverride?.trim() || record.lastIps[0] || '').trim();
    if (!host) {
      throw new Error('请先输入词典笔当前的局域网 IP 地址。');
    }
    const port =
      typeof portOverride === 'number' && Number.isInteger(portOverride) && portOverride >= 1 && portOverride <= 65535
        ? portOverride
        : record.port || 22;

    const keyPair = ensureTunnelKeyPair(this.paths.sshDir);
    await this.closeWirelessSession();
    this.cachedAgentTunnel = null;

    const tunnel = await SshLocalForwardTunnel.open({
      host,
      port,
      remotePort: AGENT_REMOTE_PORT,
      privateKeyPem: keyPair.privateKeyPem,
      expectedHostKeyPublic: record.hostKeyPublic,
      onDisconnect: () => {
        if (this.activeWirelessSession?.tunnel === tunnel) {
          this.activeWirelessSession = null;
        }
      },
    });

    try {
      const probeClient = UsbAgentClient.forLocalPort(tunnel.localPort, record.id);
      const health = await probeClient.getHealth();
      if (!health.ok) {
        throw new Error('设备端 ydopen-agent 未响应健康检查');
      }
    } catch (err) {
      await tunnel.close().catch(() => undefined);
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `SSH 隧道已连通，但访问设备 127.0.0.1:${AGENT_REMOTE_PORT} 失败（请确认设备端已允许本地端口转发且 ydopen-agent 正在运行）：${msg}`,
      );
    }

    this.activeWirelessSession = {
      deviceId: record.id,
      host,
      port,
      tunnel,
    };
    this.syncPairedWirelessMetadata(record.id, {
      wifiIps: [host],
      port,
      connectedNow: true,
    });
    return this.getSnapshot();
  }

  async disconnectWirelessDevice(): Promise<AppSnapshot> {
    await this.closeWirelessSession();
    this.cachedAgentTunnel = null;
    return this.getSnapshot();
  }

  async removeWirelessDevice(deviceId: string): Promise<AppSnapshot> {
    if (this.activeWirelessSession?.deviceId === deviceId) {
      await this.closeWirelessSession();
    }
    const config = readDesktopConfig(this.paths);
    const nextList = (config.wirelessDevices ?? []).filter((d) => d.id !== deviceId);
    updateDesktopConfig(this.paths, { wirelessDevices: nextList });
    return this.getSnapshot();
  }

  async dispose(): Promise<void> {
    this.wirelessDiscovery.close();
    await this.closeWirelessSession();
    this.cachedAgentTunnel = null;
  }

  /**
   * Ensures the current `adb shell` session has `uid=0(root)` for privileged maintenance commands
   * (shared across stock ADB root and hardened `ydopen-adbd` root maintenance channels).
   */
  private async withDeviceRootShell<T>(
    client: AdbClient,
    serial: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const initialIdentity = await client.identity(serial);
    if (initialIdentity.includes('uid=0(root)')) {
      return fn();
    }
    throw new Error(
      '当前设备 ADB 会话尚未具备 root（uid=0）权限；请先通过合法途径获取原厂 ADB root 权限或确认 ydopen-adbd 已就绪后重试。',
    );
  }

  private collectAllBackupSummaries(
    config = readDesktopConfig(this.paths),
  ): BackupSummary[] {
    const primary = listBackupSummaries(this.paths.backupsDir, [config.verifiedBackupDir]);
    if (
      !config.defaultBackupParentDir ||
      path.resolve(config.defaultBackupParentDir) === path.resolve(this.paths.backupsDir)
    ) {
      return primary;
    }
    const secondary = listBackupSummaries(config.defaultBackupParentDir);
    const merged = new Map<string, BackupSummary>();
    for (const item of [...primary, ...secondary]) {
      merged.set(path.resolve(item.backupDir), item);
    }
    return [...merged.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listBackups(): Promise<BackupSummary[]> {
    return this.collectAllBackupSummaries();
  }

  async createBackup(
    options: BackupScopeOptions,
    onProgress?: (event: BackupProgressEvent) => void,
  ): Promise<BackupVerificationResult> {
    const { client, serial } = await this.requireReadyDevice();
    const config = readDesktopConfig(this.paths);
    const parentDir =
      options.targetParentDir?.trim() ||
      config.defaultBackupParentDir?.trim() ||
      this.paths.backupsDir;
    const verification = await this.withDeviceRootShell(client, serial, () =>
      runSelectableBackup({
        adb: client,
        serial,
        parentDir,
        scope: options,
        onProgress,
      }),
    );

    if (verification.isGoldenStock) {
      updateDesktopConfig(this.paths, { verifiedBackupDir: verification.backupDir });
      this.cachedBackupCheck = { dir: verification.backupDir, result: verification };
    }
    return verification;
  }

  async deleteBackup(backupDir: string): Promise<AppSnapshot> {
    const resolved = path.resolve(backupDir);
    await deleteBackupDirectory(resolved);
    const config = readDesktopConfig(this.paths);
    if (config.verifiedBackupDir && path.resolve(config.verifiedBackupDir) === resolved) {
      updateDesktopConfig(this.paths, { verifiedBackupDir: null });
      this.cachedBackupCheck = null;
    }
    return this.getSnapshot();
  }

  async runFullBackup(
    targetParentDir?: string,
    onProgress?: (event: BackupProgressEvent) => void,
  ): Promise<BackupVerificationResult> {
    const { client, serial } = await this.requireReadyDevice();
    const parentDir = targetParentDir?.trim() || this.paths.backupsDir;
    const verification = await this.withDeviceRootShell(client, serial, () =>
      runFullStockBackup({
        adb: client,
        serial,
        parentDir,
        includeUserdata: true,
        onProgress,
      }),
    );

    updateDesktopConfig(this.paths, { verifiedBackupDir: verification.backupDir });
    this.cachedBackupCheck = { dir: verification.backupDir, result: verification };
    return verification;
  }

  async verifyAndSelectBackupDir(backupDir: string): Promise<BackupVerificationResult> {
    const verification = await verifyBackupDirectory(backupDir);
    if (verification.valid) {
      updateDesktopConfig(this.paths, { verifiedBackupDir: verification.backupDir });
      this.cachedBackupCheck = { dir: verification.backupDir, result: verification };
    }
    return verification;
  }

  async listDerivedImages(): Promise<DerivedImageManifest[]> {
    return listDerivedImages(this.paths.imagesDir);
  }

  async buildDerivedImage(
    options: BuildDerivedImageOptions,
    onProgress?: (event: HardPersistenceProgressEvent) => void,
  ): Promise<DerivedImageManifest> {
    const { client, serial, adbPath } = await this.requireReadyDevice();
    const config = readDesktopConfig(this.paths);
    let goldenDir = options.goldenBackupDir?.trim() || config.verifiedBackupDir;
    if (!goldenDir) {
      const autoFound = await findVerifiedGoldenStockBackup({
        backupsRootDir: this.paths.backupsDir,
      });
      goldenDir = autoFound?.backupDir ?? null;
    }
    const hostAdbPublicKeyLine = await this.requireHostAdbKeyLine(adbPath);
    return this.withDeviceRootShell(client, serial, () =>
      buildDerivedModImage({
        adb: client,
        serial,
        goldenBackupDir: goldenDir,
        imagesRootDir: this.paths.imagesDir,
        options: {
          ...options,
          goldenBackupDir: goldenDir ?? undefined,
        },
        hostAdbPublicKeyLine,
        onProgress,
      }),
    );
  }

  async deleteDerivedImage(imageId: string): Promise<AppSnapshot> {
    await deleteDerivedImageDirectory(this.paths.imagesDir, imageId);
    return this.getSnapshot();
  }

  async flashImageToInactiveSlot(
    req: FlashInactiveSlotRequest,
    onProgress?: (event: HardPersistenceProgressEvent) => void,
  ): Promise<HardPersistenceFlashResult> {
    const { client, serial, adbPath } = await this.requireReadyDevice();
    const config = readDesktopConfig(this.paths);
    const hostAdbPublicKeyLine = await this.ensureHostAdbKeyLineSafe(adbPath);
    return this.withDeviceRootShell(client, serial, () =>
      flashSystemImageToInactiveSlot({
        adb: client,
        serial,
        imagesRootDir: this.paths.imagesDir,
        backupsRootDir: this.paths.backupsDir,
        preferredGoldenBackupDir: config.verifiedBackupDir,
        request: req,
        hostAdbPublicKeyLine,
        onProgress,
      }),
    );
  }

  async flashHardenedSlot(
    options: HardPersistenceOptions,
    onProgress?: (event: HardPersistenceProgressEvent) => void,
  ): Promise<HardPersistenceFlashResult> {
    const { client, serial, adbPath } = await this.requireReadyDevice();
    const config = readDesktopConfig(this.paths);
    let goldenDir = config.verifiedBackupDir;
    if (!goldenDir) {
      const autoFound = await findVerifiedGoldenStockBackup({
        backupsRootDir: this.paths.backupsDir,
      });
      goldenDir = autoFound?.backupDir ?? null;
    }
    const hostAdbPublicKeyLine = await this.requireHostAdbKeyLine(adbPath);
    return this.withDeviceRootShell(client, serial, () =>
      flashHardenedInactiveSlot({
        adb: client,
        serial,
        verifiedBackupDir: goldenDir,
        imagesRootDir: this.paths.imagesDir,
        backupsRootDir: this.paths.backupsDir,
        options,
        hostAdbPublicKeyLine,
        onProgress,
      }),
    );
  }

  async restoreStockSlot(
    onProgress?: (event: HardPersistenceProgressEvent) => void,
  ): Promise<HardPersistenceFlashResult> {
    const { client, serial } = await this.requireReadyDevice();
    const config = readDesktopConfig(this.paths);
    let goldenDir = config.verifiedBackupDir;
    if (!goldenDir) {
      const autoFound = await findVerifiedGoldenStockBackup({
        backupsRootDir: this.paths.backupsDir,
      });
      goldenDir = autoFound?.backupDir ?? null;
    }
    return this.withDeviceRootShell(client, serial, () =>
      restoreStockInactiveSlot({
        adb: client,
        serial,
        verifiedBackupDir: goldenDir,
        imagesRootDir: this.paths.imagesDir,
        backupsRootDir: this.paths.backupsDir,
        onProgress,
      }),
    );
  }

  async switchSlotAndReboot(): Promise<void> {
    const { client, serial } = await this.requireReadyDevice();
    await this.withDeviceRootShell(client, serial, () => switchToOtherSlotAndReboot(client, serial));
  }

  async confirmActiveSlot(): Promise<AppSnapshot> {
    const { client, serial } = await this.requireReadyDevice();
    try {
      const agentClient = new UsbAgentClient(client, serial);
      await agentClient.controlSlot('confirm');
    } catch {
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(serial, '/usr/bin/update_engine --misc=now', 15_000);
      });
    }
    return this.getSnapshot();
  }

  async rollbackSlotSelection(): Promise<AppSnapshot> {
    const { client, serial } = await this.requireReadyDevice();
    try {
      const agentClient = new UsbAgentClient(client, serial);
      await agentClient.controlSlot('rollback');
    } catch {
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(serial, '/usr/bin/update_engine --misc=clear', 15_000);
      });
    }
    return this.getSnapshot();
  }

  async hotUpdateAgent(customBinaryPath?: string): Promise<AppSnapshot> {
    const { client, serial, adbPath } = await this.requireReadyDevice();
    this.cachedAgentTunnel = null;
    const hostAdbPublicKeyLine = await this.ensureHostAdbKeyLineSafe(adbPath);
    await this.withDeviceRootShell(client, serial, () =>
      hotUpdateAgentOnDevice(
        client,
        serial,
        undefined,
        customBinaryPath,
        hostAdbPublicKeyLine,
      ),
    );
    return this.getSnapshot();
  }

  async controlService(id: string, action: ServiceAction): Promise<AppSnapshot> {
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.controlService(id, action);
    } catch (err) {
      // 原厂 ADB root 模式没有 Agent，只有防清退能直接改标记文件；Agent 自己报的错不在此列。
      const canUseAdb =
        session.transport === 'usb' &&
        id === SERVICE_APP_GUARD &&
        (action === 'start' || action === 'stop') &&
        !(await session.agentClient.getHealth().then(
          () => true,
          () => false,
        ));
      if (!canUseAdb) throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, () =>
        setAppGuardViaAdb(client, serial, action === 'start'),
      );
      return this.getSnapshot();
    }

    if (session.transport === 'wireless') {
      if (id === SERVICE_SSH && action === 'stop') {
        await this.closeWirelessSession();
      }
      return this.getSnapshot();
    }

    // 改动 USB ADB 会重新枚举 USB：Agent 在响应约 250 ms 后才动手，先等连接断开再探测。
    if (id === SERVICE_USB_ADB && action !== 'enable' && action !== 'disable') {
      await new Promise((resolve) => setTimeout(resolve, 900));
      let latest = await this.getSnapshot();
      for (let i = 0; action !== 'stop' && i < 10 && !latest.agent.reachable; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        latest = await this.getSnapshot();
      }
      return latest;
    }
    return this.getSnapshot();
  }

  async getServiceDefinition(id: string): Promise<ServiceDefinition | null> {
    const { agentClient } = await this.requireAgentSession();
    return (await agentClient.getService(id)).definition ?? null;
  }

  async saveService(id: string, request: ServiceSaveRequest): Promise<AppSnapshot> {
    const { agentClient } = await this.requireAgentSession();
    await agentClient.saveService(id, request);
    return this.getSnapshot();
  }

  async deleteService(id: string): Promise<AppSnapshot> {
    const { agentClient } = await this.requireAgentSession();
    await agentClient.deleteService(id);
    return this.getSnapshot();
  }

  async resumeCustomServices(): Promise<AppSnapshot> {
    const { agentClient } = await this.requireAgentSession();
    await agentClient.resumeCustomServices();
    return this.getSnapshot();
  }

  async listLocalSshPublicKeys(): Promise<LocalSshPublicKey[]> {
    return scanLocalSshPublicKeys();
  }

  async listLocalAdbPublicKeys(): Promise<LocalAdbPublicKey[]> {
    return scanLocalAdbPublicKeys(this.paths.adbDir);
  }

  async listDeviceAdbKeys(): Promise<AdbAuthorizedKeysSnapshot> {
    const session = await this.requireAgentSession();
    return session.agentClient.listAdbKeys();
  }

  async addDeviceAdbKey(publicKey: string): Promise<AdbAuthorizedKeysSnapshot> {
    const session = await this.requireAgentSession();
    return session.agentClient.addAdbKey(publicKey.trim());
  }

  async removeDeviceAdbKey(publicKey: string): Promise<AdbAuthorizedKeysSnapshot> {
    const session = await this.requireAgentSession();
    return session.agentClient.removeAdbKey(publicKey.trim());
  }

  async listDeviceSshKeys(): Promise<SshAuthorizedKeyEntry[]> {
    const session = await this.requireAgentSession();
    try {
      const res = await session.agentClient.listSshKeys();
      return res.keys;
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, async () => {
        const raw = await client
          .shell(serial, 'cat /userdisk/ydopen/config/ssh/authorized_keys 2>/dev/null || true', 10_000)
          .catch(() => '');
        const keys: SshAuthorizedKeyEntry[] = [];
        for (const line of raw.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          try {
            const parsed = parseSshPublicKeyLine(trimmed);
            if (!keys.some((k) => k.keyId === parsed.keyId)) {
              keys.push(parsed);
            }
          } catch {
            keys.push({
              keyId: trimmed,
              keyType: 'custom',
              keyPreview: trimmed.slice(0, 24),
              comment: '',
              rawLine: trimmed,
            });
          }
        }
        return keys;
      });
    }
  }

  async addDeviceSshKey(publicKey: string): Promise<SshAuthorizedKeyEntry[]> {
    const parsed = parseSshPublicKeyLine(publicKey);
    const session = await this.requireAgentSession();
    try {
      const res = await session.agentClient.addSshKey(parsed.rawLine);
      return res.keys;
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, async () => {
        const existing = await this.listDeviceSshKeys();
        const nextLines = existing
          .filter((k) => k.keyId !== parsed.keyId)
          .map((k) => k.rawLine);
        nextLines.push(parsed.rawLine);
        const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-sshkey-'));
        try {
          const localAuth = path.join(scratch, 'authorized_keys');
          await fs.promises.writeFile(localAuth, `${nextLines.join('\n')}\n`, {
            encoding: 'utf8',
            mode: 0o600,
          });
          await client.shell(
            serial,
            'mkdir -p /userdisk/ydopen/config/ssh && chmod 700 /userdisk/ydopen/config/ssh',
            10_000,
          );
          await client.push(
            serial,
            localAuth,
            '/userdisk/ydopen/config/ssh/authorized_keys',
            15_000,
          );
          await client.shell(
            serial,
            'chmod 600 /userdisk/ydopen/config/ssh/authorized_keys',
            10_000,
          );
        } finally {
          await fs.promises.rm(scratch, { recursive: true, force: true });
        }
        return this.listDeviceSshKeys();
      });
    }
  }

  async removeDeviceSshKey(keyId: string): Promise<SshAuthorizedKeyEntry[]> {
    const needle = keyId.trim();
    if (!needle) {
      throw new Error('缺少待删除的 SSH 公钥标识');
    }
    const session = await this.requireAgentSession();
    try {
      const res = await session.agentClient.removeSshKey(needle);
      return res.keys;
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, async () => {
        const existing = await this.listDeviceSshKeys();
        const nextLines = existing
          .filter((k) => k.keyId !== needle && k.rawLine !== needle)
          .map((k) => k.rawLine);
        const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-sshkey-'));
        try {
          const localAuth = path.join(scratch, 'authorized_keys');
          await fs.promises.writeFile(
            localAuth,
            nextLines.length > 0 ? `${nextLines.join('\n')}\n` : '',
            { encoding: 'utf8', mode: 0o600 },
          );
          await client.shell(
            serial,
            'mkdir -p /userdisk/ydopen/config/ssh && chmod 700 /userdisk/ydopen/config/ssh',
            10_000,
          );
          await client.push(
            serial,
            localAuth,
            '/userdisk/ydopen/config/ssh/authorized_keys',
            15_000,
          );
          await client.shell(
            serial,
            'chmod 600 /userdisk/ydopen/config/ssh/authorized_keys',
            10_000,
          );
        } finally {
          await fs.promises.rm(scratch, { recursive: true, force: true });
        }
        return this.listDeviceSshKeys();
      });
    }
  }

  async openSshTerminal(host: string, port = 22): Promise<void> {
    await launchHostSshTerminal(host, port);
  }

  async listInstalledApps(): Promise<InstalledMiniappSummary[]> {
    const snap = await this.getSnapshot();
    return snap.installedApps;
  }

  async installAmrFromPath(filePath: string, launchAfterInstall = true): Promise<AppSnapshot> {
    const validatedPath = assertValidAmrArchive(filePath);
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.getHealth();
      const amrBytes = await fs.promises.readFile(validatedPath);
      await session.agentClient.installMiniappAmr(amrBytes, '', launchAfterInstall);
      return this.getSnapshot();
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, () =>
        installMiniappAmrViaAdb(client, serial, validatedPath, { launchAfterInstall }),
      );
      return this.getSnapshot();
    }
  }

  async launchApp(appId: string): Promise<AppSnapshot> {
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.launchMiniapp(appId);
      return this.getSnapshot();
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, () =>
        launchMiniappByIdViaAdb(client, serial, appId),
      );
      return this.getSnapshot();
    }
  }

  async uninstallApp(appId: string): Promise<AppSnapshot> {
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.uninstallMiniapp(appId);
      return this.getSnapshot();
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, () =>
        uninstallMiniappByIdViaAdb(client, serial, appId),
      );
      return this.getSnapshot();
    }
  }

  async installMiniapp(): Promise<AppSnapshot> {
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.getHealth();
      const amrBytes = await fs.promises.readFile(resolveCompanionMiniappAmr());
      await session.agentClient.installMiniappAmr(amrBytes, YDOPEN_MINIAPP_ID, true);
      return this.getSnapshot();
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, () =>
        installCompanionMiniapp(client, serial, { launchAfterInstall: true }),
      );
      return this.getSnapshot();
    }
  }

  async launchMiniapp(): Promise<AppSnapshot> {
    return this.launchApp(YDOPEN_MINIAPP_ID);
  }

  async uninstallMiniapp(): Promise<AppSnapshot> {
    return this.uninstallApp(YDOPEN_MINIAPP_ID);
  }

  async buildDevMiniappFromSource(
    req: DevMiniappBuildRequest,
  ): Promise<DevMiniappBuildSummary> {
    const built = await buildMiniappAmrFromSource({
      sourceDir: req.sourceDir,
      appId: req.appId,
      appName: req.appName,
      version: req.version,
      outputAmrPath: req.exportAmrPath,
      toolsCacheDir: path.join(this.paths.toolsDir, 'quickjs'),
    });

    let pushedToDevice = false;
    let launchedOnDevice = false;

    if (req.pushAndLaunch !== false) {
      const session = await this.requireAgentSession();
      try {
        await session.agentClient.getHealth();
        await session.agentClient.installMiniappAmr(built.amrBytes, built.appId, true);
        pushedToDevice = true;
        launchedOnDevice = true;
      } catch (err) {
        if (session.transport === 'wireless') throw err;
        const { client, serial } = session;
        const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-dev-amr-'));
        const localAmr = path.join(scratch, `${built.appId}.amr`);
        try {
          await fs.promises.writeFile(localAmr, built.amrBytes);
          await this.withDeviceRootShell(client, serial, () =>
            installMiniappAmrViaAdb(client, serial, localAmr, {
              launchAfterInstall: true,
              fallbackAppId: built.appId,
            }),
          );
          pushedToDevice = true;
          launchedOnDevice = true;
        } finally {
          await fs.promises.rm(scratch, { recursive: true, force: true });
        }
      }
    }

    const snapshot = await this.getSnapshot();
    return {
      sourceDir: path.resolve(req.sourceDir),
      outputAmrPath: built.outputAmrPath,
      appId: built.appId,
      appName: built.appName,
      version: built.version,
      compiledModules: built.compiledModules,
      sizeBytes: built.sizeBytes,
      sha256: built.sha256,
      pushedToDevice,
      launchedOnDevice,
      snapshot,
    };
  }

  async listDeviceDirectory(
    dirPath = '/userdisk',
    fullFs = false,
  ): Promise<DeviceDirectoryListing> {
    const normPath = normalizeRemoteDevicePath(dirPath, { fullFs });
    const session = await this.requireAgentSession();
    try {
      return await session.agentClient.listDirectory(normPath, fullFs);
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, () =>
        listDeviceDirectoryViaAdb(client, serial, normPath, fullFs),
      );
    }
  }

  async createDeviceDirectory(dirPath: string, fullFs = false): Promise<void> {
    const normPath = normalizeRemoteDevicePath(dirPath, { fullFs, forWrite: true });
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.createDirectory(normPath, fullFs);
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(serial, `mkdir -p ${shellQuotePosix(normPath)}`, 15_000);
      });
    }
  }

  async renameDevicePath(fromPath: string, toPath: string, fullFs = false): Promise<void> {
    const normFrom = normalizeRemoteDevicePath(fromPath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    const normTo = normalizeRemoteDevicePath(toPath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.renamePath(normFrom, normTo, fullFs);
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(
          serial,
          `if [ -e ${shellQuotePosix(normTo)} ] || [ -L ${shellQuotePosix(normTo)} ]; then echo "TARGET_EXISTS" >&2; exit 1; fi; mv ${shellQuotePosix(normFrom)} ${shellQuotePosix(normTo)}`,
          15_000,
        );
      });
    }
  }

  async deleteDevicePath(targetPath: string, fullFs = false): Promise<void> {
    const normTarget = normalizeRemoteDevicePath(targetPath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.deletePath(normTarget, fullFs);
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(serial, `rm -rf ${shellQuotePosix(normTarget)}`, 30_000);
      });
    }
  }

  async chmodDevicePath(
    targetPath: string,
    modeOctal: string,
    fullFs = false,
    recursive = false,
  ): Promise<void> {
    const normMode = normalizeOctalMode(modeOctal);
    const normTarget = normalizeRemoteDevicePath(targetPath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.chmodPath(normTarget, normMode, fullFs, recursive);
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      const flag = recursive ? '-R ' : '';
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(
          serial,
          `chmod ${flag}${normMode} ${shellQuotePosix(normTarget)}`,
          recursive ? 60_000 : 15_000,
        );
      });
    }
  }

  async compressDevicePaths(
    paths: string[],
    archivePath: string,
    fullFs = false,
  ): Promise<{ path: string; bytesWritten?: number }> {
    if (!Array.isArray(paths) || paths.length === 0) {
      throw new Error('请至少选择一个文件或目录进行压缩');
    }
    const normArchive = normalizeRemoteDevicePath(archivePath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    if (!/\.(tar\.gz|tgz)$/i.test(normArchive)) {
      throw new Error('输出压缩包名称必须以 .tar.gz 或 .tgz 结尾');
    }
    const normSources = paths.map((p) => normalizeRemoteDevicePath(p, { fullFs }));
    const session = await this.requireAgentSession();
    try {
      const res = await session.agentClient.compressPaths(normSources, normArchive, fullFs);
      return { path: res.path, bytesWritten: res.bytesWritten };
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      const parentDir = path.posix.dirname(normSources[0]!);
      if (normSources.some((s) => path.posix.dirname(s) !== parentDir)) {
        throw new Error('仅支持压缩同一目录下的文件或文件夹');
      }
      const names = normSources.map((s) => shellQuotePosix(path.posix.basename(s))).join(' ');
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(
          serial,
          `tar -czf ${shellQuotePosix(normArchive)} -C ${shellQuotePosix(parentDir)} -- ${names}`,
          120_000,
        );
      });
      return { path: normArchive };
    }
  }

  async extractDeviceArchive(
    archivePath: string,
    destDir: string,
    fullFs = false,
  ): Promise<{ path: string }> {
    const normArchive = normalizeRemoteDevicePath(archivePath, { fullFs });
    const normDest = normalizeRemoteDevicePath(destDir, { fullFs, forWrite: true });
    if (!/\.(tar\.gz|tgz|tar)$/i.test(normArchive)) {
      throw new Error('仅支持解压 .tar.gz、.tgz 或 .tar 归档文件');
    }
    const session = await this.requireAgentSession();
    try {
      const res = await session.agentClient.extractArchive(normArchive, normDest, fullFs);
      return { path: res.path };
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      const isGz = /\.(tar\.gz|tgz)$/i.test(normArchive);
      await this.withDeviceRootShell(client, serial, async () => {
        const listOut = await client.shell(
          serial,
          `tar ${isGz ? '-tzf' : '-tf'} ${shellQuotePosix(normArchive)}`,
          30_000,
        );
        for (const line of listOut.split(/\r?\n/)) {
          const member = line.trim();
          if (!member) continue;
          if (member.startsWith('/') || member.split('/').includes('..')) {
            throw new Error(`安全拦截：压缩包包含非法路径条目 ${member}`);
          }
        }
        await client.shell(
          serial,
          `tar ${isGz ? '-xzf' : '-xf'} ${shellQuotePosix(normArchive)} -C ${shellQuotePosix(normDest)}`,
          120_000,
        );
      });
      return { path: normDest };
    }
  }

  async uploadLocalPathsToDevice(
    localPaths: string[],
    remoteDestDir: string,
    fullFs = false,
  ): Promise<FileTransferResult> {
    const normDest = normalizeRemoteDevicePath(remoteDestDir, { fullFs, forWrite: true });
    const plan = buildLocalUploadPlan(localPaths, normDest, fullFs);
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.getHealth();
      return await uploadPlanViaAgent(session.agentClient, plan, normDest, fullFs);
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, () =>
        uploadPlanViaAdb(client, serial, plan, normDest),
      );
    }
  }

  async downloadDevicePathToLocal(
    remotePath: string,
    localDestPath: string,
    kind: DeviceFileKind,
    fullFs = false,
  ): Promise<FileTransferResult> {
    const normRemote = normalizeRemoteDevicePath(remotePath, { fullFs });
    const resolvedLocal = path.resolve(localDestPath);
    const session = await this.requireAgentSession();

    try {
      await session.agentClient.getHealth();
      if (kind === 'dir') {
        const treeRes = await downloadDirectoryTreeViaAgent(
          session.agentClient,
          normRemote,
          resolvedLocal,
          fullFs,
        );
        return {
          transferredFiles: treeRes.files,
          totalBytes: treeRes.bytes,
          targetPath: resolvedLocal,
        };
      }
      const bytes = await session.agentClient.downloadFileStream(normRemote, resolvedLocal, fullFs);
      return {
        transferredFiles: 1,
        totalBytes: bytes,
        targetPath: resolvedLocal,
      };
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, async () => {
        await fs.promises.mkdir(path.dirname(resolvedLocal), { recursive: true });
        await client.pull(serial, normRemote, resolvedLocal, 600_000);
        const stat = await fs.promises.stat(resolvedLocal);
        return {
          transferredFiles: 1,
          totalBytes: stat.isFile() ? stat.size : 0,
          targetPath: resolvedLocal,
        };
      });
    }
  }

  async readDeviceTextFile(
    remotePath: string,
    fullFs = false,
  ): Promise<DeviceTextFileContent> {
    const normRemote = normalizeRemoteDevicePath(remotePath, { fullFs });
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-text-read-'));
    const tempFile = path.join(scratchDir, path.posix.basename(normRemote) || 'file.txt');
    try {
      await this.downloadDevicePathToLocal(normRemote, tempFile, 'file', fullFs);
      const stat = await fs.promises.stat(tempFile);
      if (stat.size > MAX_TEXT_EDIT_BYTES) {
        throw new Error(
          `文件体积超过纯文本在线查看上限（${Math.round(MAX_TEXT_EDIT_BYTES / 1024)} KiB），请导出到本机查看`,
        );
      }
      const buf = await fs.promises.readFile(tempFile);
      assertNotBinaryBuffer(buf);
      return {
        path: normRemote,
        content: buf.toString('utf8'),
        sizeBytes: buf.byteLength,
        writable: isWritableDevicePath(normRemote, fullFs),
      };
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true });
    }
  }

  async writeDeviceTextFile(
    remotePath: string,
    content: string,
    fullFs = false,
  ): Promise<{ path: string; sizeBytes: number }> {
    const normRemote = normalizeRemoteDevicePath(remotePath, {
      fullFs,
      forWrite: true,
      forDestructive: true,
    });
    const buf = Buffer.from(content, 'utf8');
    if (buf.byteLength > MAX_TEXT_EDIT_BYTES) {
      throw new Error(
        `保存内容超过在线编辑大小上限（${Math.round(MAX_TEXT_EDIT_BYTES / 1024)} KiB）`,
      );
    }
    const parentDir = path.posix.dirname(normRemote);
    const fileName = path.posix.basename(normRemote);
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-text-write-'));
    const tempFile = path.join(scratchDir, fileName);
    try {
      await fs.promises.writeFile(tempFile, buf);
      await this.uploadLocalPathsToDevice([tempFile], parentDir, fullFs);
      return { path: normRemote, sizeBytes: buf.byteLength };
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true });
    }
  }

  async listPhotos(sourceId: PhotoAlbumSourceId = 'pictures'): Promise<PhotoAlbumListing> {
    const activeDef = getPhotoAlbumSource(sourceId);
    const session = await this.requireAgentSession();
    const { serial, agentClient } = session;

    let useAgent = session.transport === 'wireless';
    if (!useAgent) {
      try {
        await agentClient.getHealth();
        useAgent = true;
      } catch {
        useAgent = false;
      }
    }

    const runWithListDir = async (
      listDir: (dirPath: string) => Promise<DeviceDirectoryListing>,
    ): Promise<PhotoAlbumListing> => {
      const sources: PhotoAlbumSourceSummary[] = [];
      let activePhotos: PhotoAlbumListing['photos'] = [];

      for (const source of PHOTO_ALBUM_SOURCES) {
        const collected = await collectPhotosFromSource(source, listDir);
        sources.push(collected.summary);
        if (source.id === activeDef.id) {
          activePhotos = collected.photos;
        }
      }

      return {
        deviceSerial: serial,
        sources,
        activeSource: activeDef.id,
        photos: activePhotos,
        fetchedAt: new Date().toISOString(),
      };
    };

    if (useAgent || session.transport === 'wireless') {
      return runWithListDir((dirPath) => agentClient.listDirectory(dirPath, false));
    }

    const { client } = session;
    return this.withDeviceRootShell(client, serial, () =>
      runWithListDir((dirPath) => listDeviceDirectoryViaAdb(client, serial, dirPath, false)),
    );
  }

  async downloadPhotoToLocalFile(
    remotePath: string,
    localDestPath: string,
  ): Promise<{ bytes: number; mimeType: string }> {
    const { normalizedPath } = assertAllowedPhotoRemotePath(remotePath);
    const res = await this.downloadDevicePathToLocal(normalizedPath, localDestPath, 'file', false);
    return {
      bytes: res.totalBytes,
      mimeType: guessImageMimeType(normalizedPath),
    };
  }

  async readPhotoBuffer(remotePath: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const { normalizedPath } = assertAllowedPhotoRemotePath(remotePath);
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-photo-'));
    const tempFile = path.join(scratchDir, path.posix.basename(normalizedPath));
    try {
      await this.downloadDevicePathToLocal(normalizedPath, tempFile, 'file', false);
      const buffer = await fs.promises.readFile(tempFile);
      return {
        buffer,
        mimeType: guessImageMimeType(normalizedPath),
      };
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true });
    }
  }

  /**
   * 读取笔端已安装 Falcon 应用的真实桌面图标（从 `/userdisk` 内的 manifest.json 定位，支持 USB 与无线隧道）。
   */
  async readMiniappIconBuffer(
    appId: string,
  ): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const safeId = assertSafeMiniappId(appId);
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-appicon-'));
    try {
      let activeSlotDir: string | null = null;
      let manifest: unknown = null;

      for (const slot of ['a', 'b'] as const) {
        const slotDir = `${MINIAPP_PKG_ROOT}/${safeId}/${slot}`;
        const manifestDest = path.join(scratchDir, `manifest-${slot}.json`);
        try {
          await this.downloadDevicePathToLocal(`${slotDir}/manifest.json`, manifestDest, 'file', false);
          const raw = await fs.promises.readFile(manifestDest, 'utf8');
          manifest = JSON.parse(raw);
          activeSlotDir = slotDir;
          break;
        } catch {
          // 尝试另一槽位
        }
      }

      if (!activeSlotDir) return null;

      const candidates = resolveManifestIconCandidates(manifest);
      for (let i = 0; i < candidates.length; i += 1) {
        const rel = candidates[i];
        const iconDest = path.join(scratchDir, `icon-${i}.bin`);
        try {
          await this.downloadDevicePathToLocal(`${activeSlotDir}/${rel}`, iconDest, 'file', false);
          const stat = await fs.promises.stat(iconDest);
          if (stat.size <= 0 || stat.size > 2 * 1024 * 1024) continue;
          const buffer = await fs.promises.readFile(iconDest);
          const mimeType = detectImageMimeFromBuffer(buffer);
          if (mimeType) {
            return { buffer, mimeType };
          }
        } catch {
          // 尝试下一个候选图标路径
        }
      }

      return null;
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true });
    }
  }

  async importLocalPhotos(
    localPaths: string[],
    sourceId: PhotoAlbumSourceId = 'pictures',
  ): Promise<PhotoImportResult> {
    if (localPaths.length === 0) {
      throw new Error('请至少选择一张要导入的图片');
    }
    const source = getPhotoAlbumSource(sourceId);
    if (!source.canUpload) {
      throw new Error(`「${source.label}」分类不支持手动导入图片，请导入到「词典笔相册」`);
    }

    const { client, serial } = await this.requireReadyDevice();
    let existingNames = new Set<string>();
    try {
      const listing = await this.listDeviceDirectory(source.rootPath, false);
      existingNames = new Set(listing.entries.map((entry) => entry.name));
    } catch {
      await this.createDeviceDirectory(source.rootPath, false);
    }

    const plan: Array<{
      kind: 'file';
      localPath: string;
      remotePath: string;
      sizeBytes: number;
    }> = [];

    for (const rawLocal of localPaths) {
      const resolvedLocal = path.resolve(rawLocal);
      const stat = await fs.promises.stat(resolvedLocal);
      if (!stat.isFile()) {
        throw new Error(`仅支持导入图片文件（不支持文件夹）：${path.basename(resolvedLocal)}`);
      }
      const safeName = buildSafeImportPhotoName(path.basename(resolvedLocal), existingNames);
      existingNames.add(safeName);
      plan.push({
        kind: 'file',
        localPath: resolvedLocal,
        remotePath: path.posix.join(source.rootPath, safeName),
        sizeBytes: stat.size,
      });
    }

    let transfer: FileTransferResult;
    try {
      const agentClient = new UsbAgentClient(client, serial);
      await agentClient.getHealth();
      transfer = await uploadPlanViaAgent(agentClient, plan, source.rootPath, false);
    } catch {
      transfer = await this.withDeviceRootShell(client, serial, () =>
        uploadPlanViaAdb(client, serial, plan, source.rootPath),
      );
    }

    return {
      importedCount: transfer.transferredFiles,
      totalBytes: transfer.totalBytes,
      targetDir: source.rootPath,
      importedPaths: plan.map((item) => item.remotePath),
    };
  }

  async exportPhotosToLocal(
    remotePaths: string[],
    localTargetPath: string,
    singleFileMode: boolean,
  ): Promise<PhotoExportResult> {
    if (remotePaths.length === 0) {
      throw new Error('请至少选择一张要导出的图片');
    }
    const validated = remotePaths.map((p) => assertAllowedPhotoRemotePath(p).normalizedPath);
    let totalBytes = 0;

    if (singleFileMode && validated.length === 1) {
      const remote = validated[0]!;
      const res = await this.downloadDevicePathToLocal(remote, localTargetPath, 'file', false);
      return {
        exportedCount: 1,
        totalBytes: res.totalBytes,
        targetPath: path.resolve(localTargetPath),
      };
    }

    const destDir = path.resolve(localTargetPath);
    await fs.promises.mkdir(destDir, { recursive: true });
    const existing = new Set<string>(await fs.promises.readdir(destDir).catch(() => []));

    for (const remote of validated) {
      const base = path.posix.basename(remote);
      const safeName = buildSafeImportPhotoName(base, existing);
      existing.add(safeName);
      const localFile = path.join(destDir, safeName);
      const res = await this.downloadDevicePathToLocal(remote, localFile, 'file', false);
      totalBytes += res.totalBytes;
    }

    return {
      exportedCount: validated.length,
      totalBytes,
      targetPath: destDir,
    };
  }

  async deletePhotos(remotePaths: string[]): Promise<PhotoDeleteResult> {
    if (remotePaths.length === 0) {
      throw new Error('请至少选择一张要删除的图片');
    }
    const validated = remotePaths.map(
      (p) => assertAllowedPhotoRemotePath(p, { forDestructive: true }).normalizedPath,
    );
    const deletedPaths: string[] = [];
    for (const remote of validated) {
      await this.deleteDevicePath(remote, false);
      deletedPaths.push(remote);
    }
    return {
      deletedCount: deletedPaths.length,
      deletedPaths,
    };
  }

  private async executeDeviceSqliteScript(remoteDbPath: string, sql: string): Promise<void> {
    const { client, serial } = await this.requireReadyDevice();
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-sql-'));
    const localSqlPath = path.join(scratchDir, 'mutation.sql');
    const remoteSqlPath = `/tmp/ydopen-sql-${Date.now()}-${Math.floor(Math.random() * 10000)}.sql`;

    try {
      await fs.promises.writeFile(localSqlPath, `${sql}\n`, 'utf8');
      await client.push(serial, localSqlPath, remoteSqlPath, 30_000);
      await this.withDeviceRootShell(client, serial, async () => {
        const cmd = [
          `if [ ! -f ${shellQuotePosix(remoteDbPath)} ]; then rm -f ${shellQuotePosix(remoteSqlPath)}; echo "DB_NOT_FOUND" >&2; exit 1; fi`,
          `sqlite3 -cmd '.timeout 5000' ${shellQuotePosix(remoteDbPath)} < ${shellQuotePosix(remoteSqlPath)}`,
          'rc=$?',
          `rm -f ${shellQuotePosix(remoteSqlPath)}`,
          'exit $rc',
        ].join('; ');
        await client.shell(serial, cmd, 30_000);
      });
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async loadWordbookSnapshot(preferredTable?: string): Promise<WordbookSnapshot> {
    const { serial } = await this.requireAgentSession();
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-wb-'));
    const localWordbookPath = path.join(scratchDir, 'wordbook.db');
    const localHistoryPath = path.join(scratchDir, 'history.db');

    try {
      let tables: WordbookSnapshot['tables'] = [];
      let activeTable: string | null = null;
      let words: WordbookSnapshot['words'] = [];
      let history: HistoryWordEntry[] = [];

      try {
        await this.downloadDevicePathToLocal(
          WORDBOOK_DB_REMOTE_PATH,
          localWordbookPath,
          'file',
          false,
        );
        const parsed = readWordbookDatabase(localWordbookPath, preferredTable);
        tables = parsed.tables;
        activeTable = parsed.activeTable;
        words = parsed.words;
      } catch {
        // 设备尚未生成 wordbook.db 时保持空态
      }

      try {
        await this.downloadDevicePathToLocal(
          HISTORY_DB_REMOTE_PATH,
          localHistoryPath,
          'file',
          false,
        );
        history = readHistoryDatabase(localHistoryPath);
      } catch {
        // 设备尚未生成 history.db 时保持空态
      }

      return {
        deviceSerial: serial,
        tables,
        activeTable,
        words,
        history,
        fetchedAt: new Date().toISOString(),
      };
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async upsertWordbookEntries(
    tableName: string,
    items: WordbookUpsertItem[],
  ): Promise<WordbookMutationResult> {
    const safeTable = assertValidWordbookTableName(tableName);
    const cleaned = items.filter((item) => item.word.trim().length > 0);
    if (cleaned.length === 0) {
      throw new Error('请至少提供一条有效词条');
    }
    const sql = buildWordbookUpsertSql(safeTable, cleaned);
    await this.executeDeviceSqliteScript(WORDBOOK_DB_REMOTE_PATH, sql);
    return {
      affectedCount: cleaned.length,
      tableName: safeTable,
    };
  }

  async deleteWordbookEntries(
    tableName: string,
    keys: WordbookKeyRef[],
  ): Promise<WordbookMutationResult> {
    const safeTable = assertValidWordbookTableName(tableName);
    if (keys.length === 0) {
      throw new Error('请至少选择一条要删除的生词');
    }
    const sql = buildWordbookDeleteSql(safeTable, keys);
    await this.executeDeviceSqliteScript(WORDBOOK_DB_REMOTE_PATH, sql);
    return {
      affectedCount: keys.length,
      tableName: safeTable,
    };
  }

  async deleteHistoryEntries(keys: WordbookKeyRef[]): Promise<WordbookMutationResult> {
    if (keys.length === 0) {
      throw new Error('请至少选择一条要删除的查词记录');
    }
    const sql = buildHistoryDeleteSql(keys);
    await this.executeDeviceSqliteScript(HISTORY_DB_REMOTE_PATH, sql);
    return {
      affectedCount: keys.length,
    };
  }

  async loadClassNotesSnapshot(): Promise<ClassNotesSnapshot> {
    const { serial } = await this.requireAgentSession();
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-cn-'));
    const localDbPath = path.join(scratchDir, 'classnote.db');

    try {
      let notes: ClassNotesSnapshot['notes'] = [];
      try {
        await this.downloadDevicePathToLocal(CLASSNOTE_DB_REMOTE_PATH, localDbPath, 'file', false);
        notes = readClassNoteDatabase(localDbPath);
      } catch {
        // 设备尚未生成 classnote.db 时保持空态
      }

      return {
        deviceSerial: serial,
        notes,
        fetchedAt: new Date().toISOString(),
      };
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async deleteClassNote(noteId: number): Promise<void> {
    const sql = buildDeleteClassNoteSql(noteId);
    await this.executeDeviceSqliteScript(CLASSNOTE_DB_REMOTE_PATH, sql);
  }

  async loadReciterSnapshot(preferredBookKey?: string): Promise<ReciterSnapshot> {
    const { serial } = await this.requireAgentSession();
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-reciter-'));
    const localDbPath = path.join(scratchDir, 'reciter.db');

    try {
      let userStats: ReciterSnapshot['userStats'] = null;
      let books: ReciterSnapshot['books'] = [];
      let activeBookKey: string | null = null;
      let words: ReciterSnapshot['words'] = [];
      let dailyHistory: ReciterSnapshot['dailyHistory'] = [];

      try {
        await this.downloadDevicePathToLocal(RECITER_DB_REMOTE_PATH, localDbPath, 'file', false);
        const parsed = readReciterDatabase(localDbPath, preferredBookKey);
        userStats = parsed.userStats;
        books = parsed.books;
        activeBookKey = parsed.activeBookKey;
        words = parsed.words;
        dailyHistory = parsed.dailyHistory;
      } catch {
        // 设备尚未生成 reciter.db 时保持空态
      }

      return {
        deviceSerial: serial,
        userStats,
        books,
        activeBookKey,
        words,
        dailyHistory,
        fetchedAt: new Date().toISOString(),
      };
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async readRemoteTextFile(remotePath: string): Promise<string | null> {
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-cfg-'));
    const localFile = path.join(scratchDir, 'file.txt');
    try {
      await this.downloadDevicePathToLocal(remotePath, localFile, 'file', true);
      return await fs.promises.readFile(localFile, 'utf8');
    } catch {
      return null;
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async writeRemoteTextFileAtomic(
    remotePath: string,
    content: string,
    modeOctal = '0644',
  ): Promise<void> {
    const { client, serial } = await this.requireReadyDevice();
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-cfgw-'));
    const localFile = path.join(scratchDir, 'file.txt');
    const remoteStage = `/tmp/ydopen-cfg-${Date.now()}-${Math.floor(Math.random() * 10000)}.tmp`;
    try {
      await fs.promises.writeFile(localFile, content, 'utf8');
      await client.push(serial, localFile, remoteStage, 30_000);
      await this.withDeviceRootShell(client, serial, async () => {
        const cmd = [
          `chmod ${modeOctal} ${shellQuotePosix(remoteStage)}`,
          `mv ${shellQuotePosix(remoteStage)} ${shellQuotePosix(remotePath)}`,
          'sync',
        ].join(' && ');
        await client.shell(serial, cmd, 20_000);
      });
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async scanStorageCleanupTargets(
    client: AdbClient,
    serial: string,
  ): Promise<StorageCleanupTarget[]> {
    const script = [
      'measure_dir() {',
      '  id="$1"; dir="$2"',
      '  if [ ! -d "$dir" ]; then printf "STAT\\t%s\\t0\\t0\\t%s\\n" "$id" "$dir"; return; fi',
      '  cnt=$(find "$dir" -type f 2>/dev/null | wc -l | tr -d " ")',
      '  kb=$(du -sk "$dir" 2>/dev/null | awk "{print \\$1}")',
      '  [ -z "$cnt" ] && cnt=0',
      '  [ -z "$kb" ] && kb=0',
      '  if [ "$cnt" -eq 0 ]; then bytes=0; else bytes=$((kb * 1024)); fi',
      '  printf "STAT\\t%s\\t%s\\t%s\\t%s\\n" "$id" "$cnt" "$bytes" "$dir"',
      '}',
      'measure_dir corefile /userdisk/corefile',
      'measure_dir failed-ocr /userdisk/FailedOcr_autoUpload',
      'measure_dir miniapp-global-cache /userdisk/miniapp/cache',
      'pkg_cnt=0; pkg_kb=0; pkg_paths=""',
      'for d in /userdisk/secondary/miniapp/data/mini_app/pkg/*/data/cache; do',
      '  [ -d "$d" ] || continue',
      '  c=$(find "$d" -type f 2>/dev/null | wc -l | tr -d " ")',
      '  [ -z "$c" ] && c=0',
      '  if [ "$c" -gt 0 ]; then',
      '    k=$(du -sk "$d" 2>/dev/null | awk "{print \\$1}")',
      '    [ -z "$k" ] && k=0',
      '    pkg_cnt=$((pkg_cnt + c))',
      '    pkg_kb=$((pkg_kb + k))',
      '    pkg_paths="${pkg_paths}${d},"',
      '  fi',
      'done',
      'if [ "$pkg_cnt" -eq 0 ]; then pkg_bytes=0; else pkg_bytes=$((pkg_kb * 1024)); fi',
      'printf "STAT\\tminiapp-pkg-caches\\t%s\\t%s\\t%s\\n" "$pkg_cnt" "$pkg_bytes" "$pkg_paths"',
    ].join('\n');

    const stats = new Map<CleanupTargetId, { fileCount: number; totalBytes: number; paths: string[] }>();
    try {
      const out = await this.withDeviceRootShell(client, serial, () =>
        client.shell(serial, script, 20_000),
      );
      for (const line of out.split(/\r?\n/)) {
        if (!line.startsWith('STAT\t')) continue;
        const cols = line.split('\t');
        const id = cols[1] as CleanupTargetId;
        const fileCount = Number.parseInt(cols[2] ?? '0', 10) || 0;
        const totalBytes = Number.parseInt(cols[3] ?? '0', 10) || 0;
        const rawPaths = (cols[4] ?? '')
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean);
        stats.set(id, { fileCount, totalBytes, paths: rawPaths });
      }
    } catch {
      // ignore and fall back to zero stats
    }

    return CLEANUP_TARGET_DEFINITIONS.map((def) => {
      const hit = stats.get(def.id);
      return {
        id: def.id,
        label: def.label,
        description: def.description,
        paths: hit?.paths ?? [],
        fileCount: hit?.fileCount ?? 0,
        totalBytes: hit?.totalBytes ?? 0,
      };
    });
  }

  async loadStockConfigSnapshot(): Promise<StockConfigSnapshot> {
    const session = await this.requireAgentSession();
    const { serial } = session;
    const [wpaRaw, cleanupTargets] = await Promise.all([
      this.readRemoteTextFile(WPA_SUPPLICANT_CONF_PATH),
      session.transport === 'usb'
        ? this.scanStorageCleanupTargets(session.client, serial)
        : Promise.resolve(
            CLEANUP_TARGET_DEFINITIONS.map((def) => ({
              id: def.id,
              label: def.label,
              description: def.description,
              paths: [],
              fileCount: 0,
              totalBytes: 0,
            })),
          ),
    ]);

    const wifiNetworks = wpaRaw ? parseWpaSupplicantConf(wpaRaw) : [];

    let parentControls: StockConfigSnapshot['parentControls'] = [];
    const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-pc-'));
    const localPcPath = path.join(scratchDir, 'parentcontrol.db');
    try {
      await this.downloadDevicePathToLocal(PARENT_CONTROL_DB_PATH, localPcPath, 'file', false);
      parentControls = readParentControlDatabase(localPcPath);
    } catch {
      // parentcontrol.db 不存在时返回空列表
    } finally {
      await fs.promises.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
    }

    return {
      deviceSerial: serial,
      wifiNetworks,
      parentControls,
      cleanupTargets,
      fetchedAt: new Date().toISOString(),
    };
  }

  async addDeviceWifiNetwork(req: DeviceWifiAddRequest): Promise<StockConfigSnapshot> {
    const current = (await this.readRemoteTextFile(WPA_SUPPLICANT_CONF_PATH)) ?? '';
    const updated = addNetworkToWpaSupplicantConf(current, req);
    await this.writeRemoteTextFileAtomic(WPA_SUPPLICANT_CONF_PATH, updated, '0600');
    const { client, serial } = await this.requireReadyDevice();
    await this.withDeviceRootShell(client, serial, () =>
      client.shell(serial, 'wpa_cli -i wlan0 reconfigure >/dev/null 2>&1 || true', 10_000),
    );
    return this.loadStockConfigSnapshot();
  }

  async removeDeviceWifiNetwork(index: number): Promise<StockConfigSnapshot> {
    const current = await this.readRemoteTextFile(WPA_SUPPLICANT_CONF_PATH);
    if (!current) {
      throw new Error('设备上未找到 wpa_supplicant.conf');
    }
    const updated = removeNetworkFromWpaSupplicantConf(current, index);
    await this.writeRemoteTextFileAtomic(WPA_SUPPLICANT_CONF_PATH, updated, '0600');
    const { client, serial } = await this.requireReadyDevice();
    await this.withDeviceRootShell(client, serial, () =>
      client.shell(serial, 'wpa_cli -i wlan0 reconfigure >/dev/null 2>&1 || true', 10_000),
    );
    return this.loadStockConfigSnapshot();
  }

  async setParentControlScene(
    userId: string,
    sceneId: string,
    enabled: boolean,
  ): Promise<StockConfigSnapshot> {
    const sql = buildSetParentControlSql(userId, sceneId, enabled);
    await this.executeDeviceSqliteScript(PARENT_CONTROL_DB_PATH, sql);
    return this.loadStockConfigSnapshot();
  }

  async runStorageCleanup(targetIds: CleanupTargetId[]): Promise<{
    result: StorageCleanupResult;
    snapshot: StockConfigSnapshot;
  }> {
    if (targetIds.length === 0) {
      throw new Error('请至少选择一项要清理的目录');
    }
    const { client, serial } = await this.requireReadyDevice();
    const beforeTargets = await this.scanStorageCleanupTargets(client, serial);
    const beforeMap = new Map(beforeTargets.map((t) => [t.id, t]));

    const cmds: string[] = [];
    const clearedTargetIds: CleanupTargetId[] = [];
    let expectedFiles = 0;
    let expectedBytes = 0;

    for (const id of targetIds) {
      const info = beforeMap.get(id);
      if (!info) continue;
      clearedTargetIds.push(id);
      expectedFiles += info.fileCount;
      expectedBytes += info.totalBytes;
      if (id === 'corefile') {
        cmds.push('find /userdisk/corefile -mindepth 1 -delete 2>/dev/null || true');
      } else if (id === 'failed-ocr') {
        cmds.push('find /userdisk/FailedOcr_autoUpload -mindepth 1 -delete 2>/dev/null || true');
      } else if (id === 'miniapp-global-cache') {
        cmds.push('find /userdisk/miniapp/cache -mindepth 1 -delete 2>/dev/null || true');
      } else if (id === 'miniapp-pkg-caches') {
        cmds.push(
          'for d in /userdisk/secondary/miniapp/data/mini_app/pkg/*/data/cache; do [ -d "$d" ] && find "$d" -mindepth 1 -delete 2>/dev/null || true; done',
        );
      }
    }

    if (cmds.length > 0) {
      await this.withDeviceRootShell(client, serial, () =>
        client.shell(serial, cmds.join('; '), 30_000),
      );
    }

    const snapshot = await this.loadStockConfigSnapshot();
    return {
      result: {
        clearedTargetIds,
        freedBytes: expectedBytes,
        removedFiles: expectedFiles,
      },
      snapshot,
    };
  }

  async captureScreenshot(): Promise<ScreenshotCaptureResult> {
    const session = await this.requireAgentSession();
    let pngBytes: Buffer;
    try {
      pngBytes = await session.agentClient.captureScreenshotPng();
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      const { client, serial } = session;
      pngBytes = await this.withDeviceRootShell(client, serial, async () => {
        const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-cap-'));
        const remotePng = `/tmp/ydopen-cap-${Date.now()}.png`;
        const localPng = path.join(scratch, 'capture.png');
        try {
          const out = await client.shell(
            serial,
            `hal-screen on >/dev/null 2>&1 || true; sleep 0.25; /usr/bin/miniapp_cli capture ${remotePng}`,
            20_000,
          );
          assertMiniappCliSuccess(out);
          await client.pull(serial, remotePng, localPng, 20_000);
          return await fs.promises.readFile(localPng);
        } finally {
          await client.shell(serial, `rm -f ${remotePng}`, 8_000).catch(() => undefined);
          await fs.promises.rm(scratch, { recursive: true, force: true });
        }
      });
    }

    const { width, height } = parsePngDimensions(pngBytes);
    return {
      pngBase64: pngBytes.toString('base64'),
      width,
      height,
      byteLength: pngBytes.length,
      capturedAt: new Date().toISOString(),
    };
  }

  async streamLiveScreenFrames(
    signal: AbortSignal,
    onPacket: (packet: ScreenStreamPacket) => void,
  ): Promise<void> {
    return this.withFastAgentClient((agentClient) =>
      agentClient.openScreenStream({ signal, onPacket }),
    );
  }

  async sendScreenInput(req: ScreenInputRequest): Promise<ScreenInputResponse> {
    return this.withFastAgentClient((agentClient) => agentClient.sendScreenInput(req));
  }

  async readDeviceLog(req: DeviceLogReadRequest): Promise<DeviceLogReadResult> {
    const session = await this.requireAgentSession();
    try {
      return await session.agentClient.readDeviceLog(req);
    } catch (err) {
      if (session.transport === 'wireless' || isServiceLog(req.source)) throw err;
      const { client, serial } = session;
      return this.withDeviceRootShell(client, serial, async () => {
        const maxBytes = Math.min(Math.max(req.maxBytes ?? 65536, 1024), 262144);
        let remotePath: string | null = null;
        let selectedFile: string | null = null;
        let availableFiles: string[] = [];

        if (req.source === 'agent') {
          remotePath = '/userdisk/ydopen/logs/ydopen-agent.log';
          selectedFile = 'ydopen-agent.log';
          availableFiles = ['ydopen-agent.log'];
        } else if (req.source === 'sshd') {
          remotePath = '/userdisk/ydopen/logs/sshd.log';
          selectedFile = 'sshd.log';
          availableFiles = ['sshd.log'];
        } else if (req.source === 'adbd') {
          remotePath = '/userdisk/ydopen/logs/adbd.log';
          selectedFile = 'adbd.log';
          availableFiles = ['adbd.log'];
        } else if (req.source === 'ota') {
          remotePath = '/userdata/applog/ota.log';
          selectedFile = 'ota.log';
          availableFiles = ['ota.log'];
        } else {
          const listing = await client
            .shell(serial, 'ls -1t /userdata/applog/DictPen_*.log 2>/dev/null || true', 10_000)
            .catch(() => '');
          availableFiles = listing
            .split(/\r?\n/)
            .map((l) => path.posix.basename(l.trim()))
            .filter((name) => /^DictPen_[A-Za-z0-9._-]+\.log$/.test(name));
          if (req.fileName && /^[A-Za-z0-9._-]+\.log$/.test(req.fileName) && !req.fileName.includes('..')) {
            selectedFile = req.fileName;
          } else {
            selectedFile = availableFiles[0] ?? null;
          }
          remotePath = selectedFile ? `/userdata/applog/${selectedFile}` : null;
        }

        if (!remotePath) {
          return {
            source: req.source,
            path: null,
            selectedFile: null,
            availableFiles,
            exists: false,
            totalBytes: 0,
            truncated: false,
            content: '',
          };
        }

        const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ydopen-log-'));
        const localFile = path.join(scratch, 'log.txt');
        try {
          await client.pull(serial, remotePath, localFile, 15_000);
          const stat = await fs.promises.stat(localFile);
          const totalBytes = stat.size;
          const truncated = totalBytes > maxBytes;
          const fd = await fs.promises.open(localFile, 'r');
          try {
            const readLen = Math.min(totalBytes, maxBytes);
            const buf = Buffer.alloc(readLen);
            await fd.read(buf, 0, readLen, truncated ? totalBytes - readLen : 0);
            let slice = buf;
            if (truncated) {
              const nlIdx = buf.indexOf(0x0a);
              if (nlIdx !== -1 && nlIdx + 1 < buf.length) {
                slice = buf.subarray(nlIdx + 1);
              }
            }
            return {
              source: req.source,
              path: remotePath,
              selectedFile,
              availableFiles,
              exists: true,
              totalBytes,
              truncated,
              content: slice.toString('utf8'),
            };
          } finally {
            await fd.close();
          }
        } catch {
          return {
            source: req.source,
            path: remotePath,
            selectedFile,
            availableFiles,
            exists: false,
            totalBytes: 0,
            truncated: false,
            content: '',
          };
        } finally {
          await fs.promises.rm(scratch, { recursive: true, force: true });
        }
      });
    }
  }

  async clearDeviceLog(source: ClearableDeviceLogSource): Promise<DeviceLogReadResult> {
    if (source !== 'agent' && source !== 'sshd' && source !== 'adbd' && !isServiceLog(source)) {
      throw new Error(`安全限制：不支持清空 ${String(source)} 日志`);
    }
    const session = await this.requireAgentSession();
    try {
      return await session.agentClient.clearDeviceLog(source);
    } catch (err) {
      if (session.transport === 'wireless' || isServiceLog(source)) throw err;
      const { client, serial } = session;
      const fileName =
        source === 'agent'
          ? 'ydopen-agent.log'
          : source === 'sshd'
            ? 'sshd.log'
            : 'adbd.log';
      await this.withDeviceRootShell(client, serial, async () => {
        await client.shell(
          serial,
          [
            'set -e',
            `for dir in /userdisk/ydopen/logs /run/ydopen; do`,
            `  if [ -f "$dir/${fileName}" ]; then : >"$dir/${fileName}"; fi`,
            `  rm -f "$dir/${fileName}.1"`,
            'done',
          ].join('\n'),
          10_000,
        );
      });
      return this.readDeviceLog({ source });
    }
  }

  async rebootDevice(): Promise<void> {
    const session = await this.requireAgentSession();
    try {
      await session.agentClient.rebootDevice();
      if (session.transport === 'wireless') {
        await this.closeWirelessSession();
      }
      return;
    } catch (err) {
      if (session.transport === 'wireless') throw err;
      await session.client.runRaw(['-s', session.serial, 'reboot'], 10_000);
    }
  }

  private async resolveDefaultGoldenStockBackupDir(): Promise<string | undefined> {
    const config = readDesktopConfig(this.paths);
    const found = await findVerifiedGoldenStockBackup({
      backupsRootDir: this.paths.backupsDir,
      preferredBackupDir: config.verifiedBackupDir,
    });
    return found?.valid && found.isGoldenStock ? found.backupDir : undefined;
  }

  async inspectOtaPackages(
    packagePaths: string[],
    baseBackupDir?: string,
  ): Promise<OtaInspectReport> {
    const resolvedBaseDir =
      baseBackupDir?.trim() || (await this.resolveDefaultGoldenStockBackupDir());
    return inspectLocalOtaPackages({
      packagePaths,
      baseBackupDir: resolvedBaseDir,
    });
  }

  /** 查询结果只留在内存，界面只拿到供确认的摘要。 */
  async checkOtaUpdate(): Promise<OtaPackageOfferSummary | null> {
    this.pendingOtaOffer = null;
    const session = await this.requireAgentSession();
    const offer = await session.agentClient.checkOtaUpdate();
    if (!offer) {
      return null;
    }
    const summary = summarizeOtaPackageOffer(offer);
    this.pendingOtaOffer = offer;
    return summary;
  }

  /** 下载最近一次查询到的官方更新包，并走与本地导入相同的离线核验。 */
  async downloadOtaUpdate(
    params: { confirmedHost: string; baseBackupDir?: string },
    onProgress?: (event: OtaDownloadProgressEvent) => void,
  ): Promise<OtaDownloadResult> {
    const offer = this.pendingOtaOffer;
    if (!offer) {
      throw new Error('没有可下载的更新，请先从词典笔查询');
    }
    if (this.otaDownloadAbort) {
      throw new Error('更新包正在下载中');
    }
    const abort = new AbortController();
    this.otaDownloadAbort = abort;
    try {
      const packagePath = await downloadOtaPackage({
        offer,
        confirmedHost: params.confirmedHost,
        destDir: this.paths.otaPackagesDir,
        signal: abort.signal,
        onProgress,
      });
      const report = await this.inspectOtaPackages([packagePath], params.baseBackupDir);
      return { packagePath, report };
    } finally {
      this.otaDownloadAbort = null;
    }
  }

  async deleteOtaPackage(fileName: string): Promise<AppSnapshot> {
    await deleteLocalOtaPackage(this.paths.otaPackagesDir, fileName);
    return this.getSnapshot();
  }

  cancelOtaDownload(): void {
    this.otaDownloadAbort?.abort(new Error('已取消下载，进度已保留'));
  }

  async synthesizeOtaGoldenStock(
    params: {
      baseBackupDir?: string;
      packagePaths: string[];
      label?: string;
    },
    onProgress?: (event: OtaSynthesisProgressEvent) => void,
  ): Promise<OtaSynthesisResult> {
    const resolvedBaseDir =
      params.baseBackupDir?.trim() || (await this.resolveDefaultGoldenStockBackupDir());
    if (!resolvedBaseDir) {
      throw new Error('未找到已校验的原厂全量母盘，请先完成原厂全量备份或显式指定基线母盘');
    }

    return synthesizeOtaGoldenStockBackup({
      baseBackupDir: resolvedBaseDir,
      packagePaths: params.packagePaths,
      backupsDir: this.paths.backupsDir,
      label: params.label,
      onProgress,
    });
  }

  async updateSettings(patch: DesktopSettingsPatch): Promise<AppSnapshot> {
    const update: Partial<ReturnType<typeof readDesktopConfig>> = {};
    if ('customAdbPath' in patch) {
      update.customAdbPath = patch.customAdbPath?.trim() || null;
      this.cachedAgentTunnel = null;
    }
    if ('defaultBackupParentDir' in patch) {
      update.defaultBackupParentDir = patch.defaultBackupParentDir?.trim() || null;
    }
    if ('themeMode' in patch && patch.themeMode) {
      update.themeMode = patch.themeMode;
    }
    updateDesktopConfig(this.paths, update);
    return this.getSnapshot();
  }
}
