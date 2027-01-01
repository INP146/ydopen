import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Disc,
  FileCheck2,
  FolderOpen,
  FolderSearch,
  HardDriveDownload,
  KeyRound,
  Layers,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Usb,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  YDOPEN_BUNDLED_AGENT_VERSION,
  isAbActiveSlotConfirmed,
  type AppSnapshot,
  type BackupProgressEvent,
  type BackupVerificationResult,
  type HardPersistenceFlashResult,
  type HardPersistenceProgressEvent,
  type OtaDownloadProgressEvent,
  type OtaInspectReport,
  type OtaPackageOfferSummary,
  type OtaSynthesisProgressEvent,
  type PostFlashAction,
} from '../../shared/ipc.js';
import { desktopApi, formatBytes } from '../api.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../components/ui/alert-dialog.js';
import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import { Checkbox } from '../components/ui/checkbox.js';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../components/ui/collapsible.js';
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import { Progress } from '../components/ui/progress.js';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.js';
import { maskBackupId, maskPath } from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';
import { cn } from '../lib/utils.js';

export interface SystemBackupModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  backupProgress: BackupProgressEvent | null;
  hardProgress: HardPersistenceProgressEvent | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onClearBackupProgress: () => void;
  onClearHardProgress: () => void;
  onNotice: (msg: string) => void;
}

export function SystemBackupModule({
  snapshot,
  busyLabel,
  backupProgress,
  hardProgress,
  onRunAction,
  onRefresh,
  onSnapshotChange,
  onClearBackupProgress,
  onClearHardProgress,
  onNotice,
}: SystemBackupModuleProps) {
  const overview = snapshot.root.overview;
  const isWireless = snapshot.connection.transport === 'wireless';
  const hasControl =
    !isWireless && Boolean(snapshot.agent.reachable || snapshot.root.authenticated);

  // --- 1. 创建备份表单状态 ---
  const [scopeBootAndParam, setScopeBootAndParam] = useState<boolean>(true);
  const [scopeActiveSystem, setScopeActiveSystem] = useState<boolean>(true);
  const [scopeInactiveSystem, setScopeInactiveSystem] = useState<boolean>(false);
  const [scopeUserdata, setScopeUserdata] = useState<boolean>(true);
  const [scopeUserdataRaw, setScopeUserdataRaw] = useState<boolean>(false);
  const [backupLabel, setBackupLabel] = useState<string>('');
  const [inspectedBackup, setInspectedBackup] =
    useState<BackupVerificationResult | null>(null);
  const { privacyMode, knownSerials } = usePrivacy();

  // --- 2. 派生魔改镜像表单状态 ---
  const goldenBackups = snapshot.backups.filter((b) => b.isGoldenStock);
  const [selectedGoldenDir, setSelectedGoldenDir] = useState<string>('');
  const [imageLabel, setImageLabel] = useState<string>('');
  const [rootPassword, setRootPassword] = useState<string>('');
  const [rootPasswordConfirm, setRootPasswordConfirm] = useState<string>('');
  const [activeHardJob, setActiveHardJob] = useState<'derive' | 'flash' | null>(null);

  // --- 3. A/B 双槽刷写台状态 ---
  const [selectedFlashTarget, setSelectedFlashTarget] = useState<string>('');
  const [postFlashAction, setPostFlashAction] =
    useState<PostFlashAction>('switch-and-reboot');
  const [lastFlashResult, setLastFlashResult] =
    useState<HardPersistenceFlashResult | null>(null);

  // --- 4. 官方固件离线升级（母盘合成）状态 ---
  const [otaBaseGoldenDir, setOtaBaseGoldenDir] = useState<string>('');
  const [otaPackagePaths, setOtaPackagePaths] = useState<string[]>([]);
  const [otaLabel, setOtaLabel] = useState<string>('');
  const [otaReport, setOtaReport] = useState<OtaInspectReport | null>(null);
  const [otaProgress, setOtaProgress] = useState<OtaSynthesisProgressEvent | null>(null);
  const [otaOffer, setOtaOffer] = useState<OtaPackageOfferSummary | null>(null);
  const [otaDownload, setOtaDownload] = useState<OtaDownloadProgressEvent | null>(null);

  // --- 5. 高级维护折叠区 ---
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);

  useEffect(() => {
    if (!selectedGoldenDir && goldenBackups[0]) {
      setSelectedGoldenDir(goldenBackups[0].backupDir);
    }
    if (!otaBaseGoldenDir && goldenBackups[0]) {
      setOtaBaseGoldenDir(goldenBackups[0].backupDir);
    }
  }, [goldenBackups, selectedGoldenDir, otaBaseGoldenDir]);

  useEffect(() => desktopApi().onOtaDownloadProgress(setOtaDownload), []);

  useEffect(() => {
    return desktopApi().onOtaSynthesisProgress((ev) => {
      setOtaProgress(ev);
    });
  }, []);

  useEffect(() => {
    if (!selectedFlashTarget) {
      if (snapshot.derivedImages[0]) {
        setSelectedFlashTarget(`derived:${snapshot.derivedImages[0].imageId}`);
      } else if (goldenBackups[0]) {
        setSelectedFlashTarget(`stock:${goldenBackups[0].backupDir}`);
      }
    }
  }, [snapshot.derivedImages, goldenBackups, selectedFlashTarget]);

  // 当检测到“单槽刚硬化完而备用槽仍是原厂”时，默认贴心推荐 sync-standby-only 模式
  useEffect(() => {
    if (snapshot.connection.standbySlotNeedsSync) {
      setPostFlashAction('sync-standby-only');
    }
  }, [snapshot.connection.standbySlotNeedsSync]);

  const uninitializedStockMisc = Boolean(
    overview &&
      !overview.activeSlotHardened &&
      !overview.abState.crcValid &&
      overview.abState.slotA.priority === 0 &&
      overview.abState.slotB.priority === 0,
  );
  const activeSlotAbConfirmed = Boolean(
    overview && isAbActiveSlotConfirmed(overview.activeSlot, overview.abState),
  );
  const activeSlotConfirmed = Boolean(
    overview && (uninitializedStockMisc || activeSlotAbConfirmed),
  );

  const anyScopeChecked =
    scopeBootAndParam ||
    scopeActiveSystem ||
    scopeInactiveSystem ||
    scopeUserdata ||
    scopeUserdataRaw;

  const willCreateGoldenStock = Boolean(
    scopeBootAndParam &&
      scopeActiveSystem &&
      overview &&
      !overview.activeSlotHardened,
  );

  const rootPwMismatch = Boolean(
    rootPassword && rootPasswordConfirm && rootPassword !== rootPasswordConfirm,
  );

  const isStockFlashTarget = selectedFlashTarget.startsWith('stock:');

  function renderSlotCard(slot: '_a' | '_b') {
    const devPath = slot === '_a' ? '/dev/mmcblk0p12' : '/dev/mmcblk0p13';
    const isActive = overview?.activeSlot === slot;
    const isInactive = overview?.inactiveSlot === slot;
    const miscEntry =
      slot === '_a' ? overview?.abState.slotA : overview?.abState.slotB;

    let systemLabel = '连接设备后读取';
    if (overview) {
      if (isActive) {
        systemLabel = overview.activeSlotHardened
          ? `Ydopen 硬化系统${overview.otaDisabled ? ' · 静默 OTA 已屏蔽' : ''}`
          : '原厂系统 · 原厂 OTA 未屏蔽';
      } else if (isInactive) {
        if (overview.inactiveSlotHardened === true) {
          systemLabel = overview.inactiveSlotRecipeId
            ? `Ydopen 热备镜像 (${overview.inactiveSlotRecipeId} r${overview.inactiveSlotRecipeRev ?? 1})`
            : 'Ydopen 硬化镜像 (早期版本)';
        } else if (overview.inactiveSlotHardened === false) {
          systemLabel = '原厂系统';
        } else {
          systemLabel = '闲置系统槽';
        }
      }
    }

    return (
      <div
        key={slot}
        className={cn(
          'flex flex-col justify-between gap-2.5 rounded-xl border p-3.5 transition-colors',
          isActive
            ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
            : isInactive
              ? 'border-amber-500/35 bg-amber-500/[0.06]'
              : 'border-border/80 bg-muted/40',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'inline-flex size-7 items-center justify-center rounded-md font-mono text-xs font-bold',
                isActive
                  ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300'
                  : isInactive
                    ? 'bg-amber-500/15 text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-300'
                    : 'bg-secondary text-muted-foreground',
              )}
            >
              {slot.toUpperCase()}
            </span>
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-foreground">
                系统槽 {slot.toUpperCase()}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {devPath}
              </span>
            </div>
          </div>

          {isActive ? (
            <Badge variant="success">
              <Lock className="size-3" />
              当前运行槽 · 只读保护
            </Badge>
          ) : isInactive ? (
            <Badge variant="warning">目标闲置槽 · 可安全刷写</Badge>
          ) : (
            <Badge variant="secondary">未连接</Badge>
          )}
        </div>

        <div className="flex flex-col gap-1 border-t border-border/70 pt-2 text-xs text-foreground/85">
          <div>
            <span className="text-muted-foreground">当前槽内系统：</span>
            <span className="font-medium text-foreground">{systemLabel}</span>
          </div>
          {miscEntry && (
            <div className="font-mono text-[11px] text-muted-foreground">
              priority={miscEntry.priority} · tries={miscEntry.triesRemaining}
              {overview?.abState.lastBoot === (slot === '_a' ? 0 : 1)
                ? ' · last_boot 已固化'
                : ''}
            </div>
          )}
        </div>
      </div>
    );
  }

  const backupProgressPct = backupProgress
    ? backupProgress.totalBytes > 0
      ? Math.min(
          100,
          Math.round(
            (backupProgress.completedBytes / backupProgress.totalBytes) * 100,
          ),
        )
      : 6
    : 0;

  const hardProgressPct = hardProgress
    ? Math.min(
        100,
        Math.round((hardProgress.stepIndex / hardProgress.totalSteps) * 100),
      )
    : 0;

  const renderHardProgressBanner = () =>
    hardProgress ? (
      <div
        className={cn(
          'flex flex-col gap-2 rounded-xl border p-3.5',
          hardProgress.phase === 'failed'
            ? 'border-red-500/35 bg-red-500/[0.08]'
            : 'border-border bg-muted/45',
        )}
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span
            className={cn(
              'flex items-center gap-1.5 font-medium',
              hardProgress.phase === 'failed'
                ? 'text-red-700 dark:text-red-300'
                : 'text-foreground',
            )}
          >
            {hardProgress.phase === 'failed' && (
              <AlertTriangle className="size-3.5 text-red-600 dark:text-red-400" />
            )}
            {hardProgress.phase === 'failed'
              ? `已中止：${hardProgress.message}`
              : hardProgress.message}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            步骤 {hardProgress.stepIndex}/{hardProgress.totalSteps}
          </span>
        </div>
        <Progress
          value={hardProgressPct}
          indicatorClassName={cn(
            hardProgress.phase === 'failed'
              ? 'bg-red-500 dark:bg-red-400'
              : 'bg-sky-500 dark:bg-sky-400',
          )}
        />
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      {isWireless && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <Usb className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold">当前处于无线连接模式（底层操作已锁定）</span>
            <span className="leading-relaxed text-amber-800/85 dark:text-amber-200/85">
              分区备份、派生魔改镜像、A/B 双槽刷写与切槽重启涉及块设备与 ADB 底层链路，仅支持通过 USB 数据线执行。你仍可在此浏览本地备份库、派生镜像库或进行纯主机侧离线 OTA 包核验。
            </span>
          </div>
        </div>
      )}
      {/* ================= 1. 分区与数据备份库 ================= */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-emerald-600 dark:text-emerald-400">
              <Archive className="size-4" />
            </div>
            <div>
              <CardTitle>1. 分区与黄金母盘备份库</CardTitle>
              <CardDescription className="font-mono text-[11.5px]">
                存储目录：
                {maskPath(
                  snapshot.config.defaultBackupParentDir ||
                    snapshot.paths.backupsDir,
                  privacyMode,
                  knownSerials,
                )}
              </CardDescription>
            </div>
          </div>

          <Badge variant={goldenBackups.length > 0 ? 'success' : 'warning'}>
            {goldenBackups.length > 0
              ? `已有 ${goldenBackups.length} 份原厂母盘（防删保护）`
              : '尚未创建原厂全量母盘'}
          </Badge>
        </CardHeader>

        <CardContent className="flex flex-col gap-4 pt-4">
          {/* 创建新备份面板 */}
          <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/35 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                创建新备份（任意状态可随时导出，设备与主机双侧 SHA-256 核对）
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    setScopeBootAndParam(true);
                    setScopeActiveSystem(true);
                    setScopeInactiveSystem(false);
                    setScopeUserdata(true);
                    setScopeUserdataRaw(false);
                  }}
                >
                  全量备份预设（推荐）
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setScopeBootAndParam(false);
                    setScopeActiveSystem(false);
                    setScopeInactiveSystem(false);
                    setScopeUserdata(true);
                    setScopeUserdataRaw(false);
                  }}
                >
                  仅备份 userdata.tar.gz
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {(
                [
                  [
                    'scope-boot',
                    scopeBootAndParam,
                    setScopeBootAndParam,
                    '引导与关键参数分区（12 个）',
                    '含 mmcblk0boot0 / uboot / misc / boot_a/b / recovery',
                  ],
                  [
                    'scope-active',
                    scopeActiveSystem,
                    setScopeActiveSystem,
                    `当前活动系统槽 EROFS（${overview ? overview.activeSlot : '约 1.21 GiB'}）`,
                    '按 superblock 精确长度无损导出当前运行根分区',
                  ],
                  [
                    'scope-inactive',
                    scopeInactiveSystem,
                    setScopeInactiveSystem,
                    `对侧闲置系统槽 EROFS（${overview ? overview.inactiveSlot : '可选'}）`,
                    '可选一并备份另一侧备用系统槽镜像',
                  ],
                  [
                    'scope-userdata',
                    scopeUserdata,
                    setScopeUserdata,
                    '用户配置分区快照 (userdata.tar.gz)',
                    '保留完整 Linux 属主、权限与软链结构',
                  ],
                  [
                    'scope-userdata-raw',
                    scopeUserdataRaw,
                    setScopeUserdataRaw,
                    '高级：额外导出 fsfreeze 原始块镜像',
                    '冻结文件系统后导出 userdata 256MB 原始镜像',
                  ],
                ] as const
              ).map(([id, checked, setter, title, desc]) => (
                <label
                  key={id}
                  htmlFor={id}
                  className={cn(
                    'flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors',
                    checked
                      ? 'border-ring/60 bg-background shadow-2xs dark:border-zinc-700 dark:bg-zinc-900/75'
                      : 'border-border/70 bg-muted/30 hover:border-border',
                    id === 'scope-userdata-raw' && 'md:col-span-2',
                  )}
                >
                  <Checkbox
                    id={id}
                    checked={checked}
                    disabled={Boolean(busyLabel)}
                    onCheckedChange={(v) => setter(Boolean(v))}
                    className="mt-0.5"
                  />
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs font-medium text-foreground">
                      {title}
                    </span>
                    <span className="text-[11px] text-muted-foreground">{desc}</span>
                  </div>
                </label>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Input
                className="min-w-[240px] flex-1"
                placeholder="备份备注标签（可选，例如：出厂 4.61.0 黄金母盘 / 换词库前快照）"
                value={backupLabel}
                disabled={Boolean(busyLabel)}
                onChange={(e) => setBackupLabel(e.target.value)}
              />

              <Button
                type="button"
                disabled={Boolean(busyLabel) || !hasControl || !anyScopeChecked}
                onClick={() =>
                  void onRunAction('导出并校验备份', async () => {
                    onClearBackupProgress();
                    const res = await desktopApi().createBackup({
                      bootAndParam: scopeBootAndParam,
                      activeSystem: scopeActiveSystem,
                      inactiveSystem: scopeInactiveSystem,
                      userdata: scopeUserdata,
                      userdataRawImg: scopeUserdataRaw,
                      label: backupLabel.trim() || undefined,
                    });
                    setBackupLabel('');
                    setInspectedBackup(res);
                    await onRefresh();
                    onNotice(
                      res.isGoldenStock
                        ? '原厂全量母盘备份完成并通过双侧 SHA-256 校验（已自动开启防删保护）！'
                        : `备份导出并通过双侧 SHA-256 校验：${res.backupDir}`,
                    );
                  })
                }
              >
                <HardDriveDownload />
                {willCreateGoldenStock
                  ? '创建原厂全量母盘备份'
                  : '开始导出所选备份'}
              </Button>

              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  void onRunAction('导入校验备份目录', async () => {
                    const res = await desktopApi().pickExistingBackupDir();
                    if (res) {
                      if (!res.valid) {
                        throw new Error(
                          res.error ?? '备份目录 SHA-256 校验未通过',
                        );
                      }
                      setInspectedBackup(res);
                      await onRefresh();
                      onNotice(`备份目录完整校验通过：${res.backupDir}`);
                    }
                  })
                }
              >
                <FolderSearch />
                关联外部备份目录…
              </Button>
            </div>

            {backupProgress && (
              <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    {backupProgress.message}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {backupProgress.completedEntries}/
                    {backupProgress.totalEntries} (
                    {formatBytes(backupProgress.completedBytes)} /{' '}
                    {formatBytes(backupProgress.totalBytes)})
                  </span>
                </div>
                <Progress
                  value={backupProgressPct}
                  indicatorClassName="bg-emerald-500 dark:bg-emerald-400"
                />
              </div>
            )}
          </div>

          {/* 备份列表表格 */}
          {snapshot.backups.length === 0 ? (
            <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              本地备份库尚无备份记录。首次制作魔改镜像前必须先导出一份「原厂全量母盘备份」。
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>备份备注 / ID</TableHead>
                    <TableHead>类型属性</TableHead>
                    <TableHead>固件 / 源槽</TableHead>
                    <TableHead>条目 / 总大小</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {snapshot.backups.map((b) => (
                    <TableRow key={b.backupDir}>
                      <TableCell>
                        <div className="font-medium text-foreground">
                          {b.label
                            ? maskBackupId(b.label, privacyMode, knownSerials)
                            : maskBackupId(b.backupId, privacyMode, knownSerials)}
                        </div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {maskBackupId(b.backupId, privacyMode, knownSerials)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          {b.isGoldenStock ? (
                            <Badge variant="success">
                              <ShieldCheck className="size-3" />
                              原厂母盘
                            </Badge>
                          ) : (
                            <Badge variant="secondary">日常备份</Badge>
                          )}
                          {b.hasUserdataArchive && (
                            <Badge variant="outline">含 userdata</Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-foreground/85">
                        OS {b.osVersion} ({b.activeSlot})
                      </TableCell>
                      <TableCell className="font-mono text-foreground/85 tabular-nums">
                        {b.entryCount} 项 · {formatBytes(b.totalBytes)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={Boolean(busyLabel)}
                            onClick={() =>
                              void onRunAction('校验备份 SHA-256', async () => {
                                const res = await desktopApi().verifyBackupDir(
                                  b.backupDir,
                                );
                                setInspectedBackup(res);
                                if (!res.valid) {
                                  throw new Error(
                                    res.error ?? '备份校验未通过',
                                  );
                                }
                                await onRefresh();
                                onNotice(
                                  `备份「${b.label || b.backupId}」全部文件 SHA-256 校验通过！`,
                                );
                              })
                            }
                          >
                            <FileCheck2 />
                            核验清单
                          </Button>

                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              void desktopApi().openPathInFinder(b.backupDir)
                            }
                          >
                            <FolderOpen />
                            目录
                          </Button>

                          {b.protected || b.isGoldenStock ? (
                            <span className="inline-flex items-center gap-1 px-1.5 text-[11px] text-muted-foreground">
                              <Lock className="size-3" />
                              防删
                            </span>
                          ) : (
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={Boolean(busyLabel)}
                                  className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                >
                                  <Trash2 />
                                  删除
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>
                                    确认删除备份「
                                    {b.label
                                      ? maskBackupId(b.label, privacyMode, knownSerials)
                                      : maskBackupId(b.backupId, privacyMode, knownSerials)}
                                    」？
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    将从本地磁盘永久删除该日常备份目录（
                                    <code className="font-mono text-foreground">
                                      {maskBackupId(b.backupId, privacyMode, knownSerials)}
                                    </code>
                                    ），受防删保护的原厂全量母盘不会受影响。
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>取消</AlertDialogCancel>
                                  <AlertDialogAction
                                    className="bg-red-500 text-white hover:bg-red-600"
                                    onClick={() =>
                                      void onRunAction('删除备份', async () => {
                                        const next =
                                          await desktopApi().deleteBackup(
                                            b.backupDir,
                                          );
                                        onSnapshotChange(next);
                                        if (
                                          inspectedBackup?.backupDir ===
                                          b.backupDir
                                        ) {
                                          setInspectedBackup(null);
                                        }
                                        onNotice(`已删除日常备份 ${b.backupId}`);
                                      })
                                    }
                                  >
                                    确认删除
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {/* 备份 SHA-256 核验详情面板 */}
          {inspectedBackup?.manifest && (
            <div className="overflow-hidden rounded-xl border border-emerald-500/25 bg-card">
              <div className="flex items-center justify-between gap-2 border-b border-border bg-emerald-500/[0.08] px-3.5 py-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    备份核验清单：
                    {inspectedBackup.manifest.backupId
                      ? maskBackupId(
                          inspectedBackup.manifest.backupId,
                          privacyMode,
                          knownSerials,
                        )
                      : maskPath(
                          inspectedBackup.backupDir,
                          privacyMode,
                          knownSerials,
                        )}
                  </span>
                  <Badge
                    variant={inspectedBackup.valid ? 'success' : 'danger'}
                  >
                    {inspectedBackup.valid ? 'SHA-256 全部通过' : '校验失败'}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setInspectedBackup(null)}
                >
                  <X />
                  收起
                </Button>
              </div>
              <div className="max-h-64 overflow-y-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>分区 / 条目</TableHead>
                      <TableHead>源设备路径</TableHead>
                      <TableHead>文件名</TableHead>
                      <TableHead>大小</TableHead>
                      <TableHead>SHA-256</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {inspectedBackup.manifest.entries.map((entry) => (
                      <TableRow key={entry.fileName}>
                        <TableCell className="font-mono text-foreground">
                          {entry.name}
                        </TableCell>
                        <TableCell className="font-mono text-muted-foreground">
                          {entry.devicePath}
                        </TableCell>
                        <TableCell className="font-mono text-foreground/85">
                          {entry.fileName}
                        </TableCell>
                        <TableCell className="font-mono text-foreground/85 tabular-nums">
                          {formatBytes(entry.sizeBytes)}
                        </TableCell>
                        <TableCell
                          className="font-mono text-muted-foreground"
                          title={entry.sha256}
                        >
                          {entry.sha256.slice(0, 16)}…
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ================= 2. 魔改系统镜像库 ================= */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
              <Disc className="size-4" />
            </div>
            <div>
              <CardTitle>2. 魔改系统镜像库（从原厂母盘纯净派生）</CardTitle>
              <CardDescription>
                拒绝在已魔改槽上二次叠补丁；每次从「原厂母盘」纯净打入{' '}
                <code className="font-mono">cv1813-x8-gen1 r1</code> 跳板（含{' '}
                <code className="font-mono">runOtaMgr.orig</code> 静默 OTA 屏蔽）并落盘{' '}
                <code className="font-mono">$YDOPEN_HOME/images/</code> 复用
              </CardDescription>
            </div>
          </div>

          <Badge variant="outline" className="font-mono">
            保底 Agent v{YDOPEN_BUNDLED_AGENT_VERSION}
          </Badge>
        </CardHeader>

        <CardContent className="flex flex-col gap-4 pt-4">
          <div className="flex flex-col gap-3.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="golden-select">输入原厂全量母盘</Label>
                {goldenBackups.length === 0 ? (
                  <div className="flex h-8 items-center rounded-md border border-dashed border-border bg-background px-2.5 text-xs text-muted-foreground">
                    请先在上方创建或关联一份原厂全量母盘备份
                  </div>
                ) : (
                  <Select
                    value={selectedGoldenDir}
                    disabled={Boolean(busyLabel)}
                    onValueChange={setSelectedGoldenDir}
                  >
                    <SelectTrigger id="golden-select">
                      <SelectValue placeholder="选择原厂全量母盘…" />
                    </SelectTrigger>
                    <SelectContent>
                      {goldenBackups.map((g) => (
                        <SelectItem key={g.backupDir} value={g.backupDir}>
                          {g.label
                            ? maskBackupId(g.label, privacyMode, knownSerials)
                            : maskBackupId(g.backupId, privacyMode, knownSerials)}{' '}
                          · OS {g.osVersion} ({g.activeSlot})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="img-label">派生镜像备注名称（可选）</Label>
                <Input
                  id="img-label"
                  placeholder="例如：主力配置 r1"
                  value={imageLabel}
                  disabled={Boolean(busyLabel)}
                  onChange={(e) => setImageLabel(e.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="img-root-pw">
                  <KeyRound className="size-3 text-muted-foreground" />
                  固化系统 root 密码（必填，SSH 登录用）
                </Label>
                <Input
                  id="img-root-pw"
                  type="password"
                  placeholder="输入要烘入镜像的 root 密码（明文不过 ADB）"
                  value={rootPassword}
                  disabled={Boolean(busyLabel)}
                  onChange={(e) => setRootPassword(e.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="img-root-pw2">
                  确认系统 root 密码
                  {rootPwMismatch && (
                    <span className="text-[11px] text-red-600 dark:text-red-400">
                      （两次输入不一致）
                    </span>
                  )}
                </Label>
                <Input
                  id="img-root-pw2"
                  type="password"
                  placeholder="再次输入 root 密码"
                  value={rootPasswordConfirm}
                  disabled={Boolean(busyLabel)}
                  onChange={(e) => setRootPasswordConfirm(e.target.value)}
                  className={cn(rootPwMismatch && 'border-red-500/60')}
                />
              </div>
            </div>

            <p className="text-[11.5px] leading-relaxed text-muted-foreground">
              USB ADB 由内置 <code className="font-mono">ydopen-adbd</code> 强制执行标准 RSA-2048 公钥认证（派生时自动烘入{' '}
              <code className="font-mono">$YDOPEN_HOME/adb/adbkey.pub</code> 只读保底，不改写原厂{' '}
              <code className="font-mono">/usr/bin/adbd</code>）；换电脑或应急救援可通过 OpenSSH 凭上述 root 密码登录。
            </p>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                disabled={
                  Boolean(busyLabel) ||
                  !hasControl ||
                  goldenBackups.length === 0 ||
                  rootPwMismatch
                }
                onClick={() =>
                  void onRunAction('从原厂母盘派生镜像', async () => {
                    if (!rootPassword) {
                      throw new Error('请填写要烘入镜像的 root 登录密码');
                    }
                    if (rootPassword !== rootPasswordConfirm) {
                      throw new Error('两次输入的 root 密码不一致');
                    }
                    onClearHardProgress();
                    setActiveHardJob('derive');
                    const manifest = await desktopApi().buildDerivedImage({
                      goldenBackupDir: selectedGoldenDir || undefined,
                      rootPassword,
                      label: imageLabel.trim() || undefined,
                    });
                    setSelectedFlashTarget(`derived:${manifest.imageId}`);
                    setImageLabel('');
                    await onRefresh();
                    onNotice(
                      `魔改镜像「${manifest.label}」(${manifest.imageId}) 已制作完成并落盘保存，现在可在下方刷写台直接刷入！`,
                    );
                  })
                }
              >
                <Sparkles />
                从原厂母盘纯净派生魔改镜像（落盘保存）
              </Button>
            </div>

            {activeHardJob === 'derive' && renderHardProgressBanner()}
          </div>

          {snapshot.derivedImages.length === 0 ? (
            <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              本地镜像库尚无已制作的魔改镜像。制作一次即可反复刷入闲置槽与同步对侧热备槽。
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>镜像名称 / ID</TableHead>
                    <TableHead>配方与保底 Agent</TableHead>
                    <TableHead>母盘 OS / ADB 认证</TableHead>
                    <TableHead>大小 / SHA-256</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {snapshot.derivedImages.map((img) => {
                    const targetVal = `derived:${img.imageId}`;
                    const isSelected = selectedFlashTarget === targetVal;
                    return (
                      <TableRow key={img.imageId}>
                        <TableCell>
                          <div className="font-medium text-foreground">
                            {img.label}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {img.imageId}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-foreground/85">
                          {img.recipeId} r{img.recipeRev} · Agent v
                          {img.bakedAgentVersion}
                        </TableCell>
                        <TableCell>
                          <span className="font-mono text-foreground/85">
                            OS {img.osVersion}
                          </span>
                          <span className="mx-1.5 text-muted-foreground/60">·</span>
                          <Badge variant="success">ydopen-adbd · RSA</Badge>
                        </TableCell>
                        <TableCell
                          className="font-mono text-muted-foreground tabular-nums"
                          title={img.sha256}
                        >
                          {formatBytes(img.sizeBytes)} ·{' '}
                          {img.sha256.slice(0, 10)}…
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant={isSelected ? 'default' : 'outline'}
                              size="xs"
                              onClick={() => setSelectedFlashTarget(targetVal)}
                            >
                              {isSelected && <Check />}
                              {isSelected ? '已选待刷' : '选入刷写台'}
                            </Button>

                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={Boolean(busyLabel)}
                                  className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                >
                                  <Trash2 />
                                  删除
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>
                                    删除派生镜像「{img.label}」？
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    将从本地镜像库移除{' '}
                                    <code className="font-mono text-foreground">
                                      {img.imageId}
                                    </code>
                                    ，原厂全量母盘不会受影响，随时可重新派生。
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>取消</AlertDialogCancel>
                                  <AlertDialogAction
                                    className="bg-red-500 text-white hover:bg-red-600"
                                    onClick={() =>
                                      void onRunAction(
                                        '删除派生镜像',
                                        async () => {
                                          const next =
                                            await desktopApi().deleteDerivedImage(
                                              img.imageId,
                                            );
                                          onSnapshotChange(next);
                                          if (isSelected) {
                                            setSelectedFlashTarget('');
                                          }
                                          onNotice(
                                            `已删除派生镜像 ${img.imageId}`,
                                          );
                                        },
                                      )
                                    }
                                  >
                                    确认删除
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ================= 3. A/B 双系统槽刷写台 ================= */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-amber-600 dark:text-amber-400">
              <Layers className="size-4" />
            </div>
            <div>
              <CardTitle>3. A/B 双系统槽刷写台</CardTitle>
              <CardDescription>
                代码级门禁锁死当前活动槽与 12 个引导分区；仅刷写对侧闲置槽并清页缓存做全量物理回读 SHA-256 核验
              </CardDescription>
            </div>
          </div>

          {overview && (
            <Badge variant={activeSlotConfirmed ? 'success' : 'danger'}>
              {activeSlotConfirmed
                ? `可写目标槽：${overview.inactiveSlot}`
                : `活动槽 ${overview.activeSlot} 未固化 · 刷写锁定`}
            </Badge>
          )}
        </CardHeader>

        <CardContent className="flex flex-col gap-4 pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {renderSlotCard('_a')}
            {renderSlotCard('_b')}
          </div>

          {overview && !activeSlotConfirmed && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/[0.08] p-3.5 text-xs leading-relaxed text-red-700 dark:text-red-200">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
              <div>
                <strong>安全红线拦截：</strong>当前活动槽（
                <code className="font-mono">{overview.activeSlot}</code>
                ）尚未在 <code className="font-mono">misc</code>{' '}
                中完成启动固化确认。请先确保词典笔已正常进入主桌面（原厂桌面会自动固化），或在下方「高级维护选项」检查{' '}
                <code className="font-mono">misc</code> 状态，严防覆写唯一回退槽。
              </div>
            </div>
          )}

          {/* 待刷镜像选择器 */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="flash-source-select">
              选择刷入对侧闲置槽（{overview?.inactiveSlot ?? '闲置槽'}）的系统镜像
            </Label>
            {snapshot.derivedImages.length === 0 &&
            goldenBackups.length === 0 ? (
              <div className="flex h-8 items-center rounded-md border border-dashed border-border bg-muted/30 px-2.5 text-xs text-muted-foreground">
                本地暂无可刷写的魔改派生镜像或原厂全量母盘
              </div>
            ) : (
              <Select
                value={selectedFlashTarget}
                disabled={Boolean(busyLabel)}
                onValueChange={setSelectedFlashTarget}
              >
                <SelectTrigger id="flash-source-select">
                  <SelectValue placeholder="选择要刷入闲置槽的系统镜像…" />
                </SelectTrigger>
                <SelectContent>
                  {snapshot.derivedImages.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>
                        魔改派生系统镜像库 ($YDOPEN_HOME/images)
                      </SelectLabel>
                      {snapshot.derivedImages.map((img) => (
                        <SelectItem
                          key={img.imageId}
                          value={`derived:${img.imageId}`}
                        >
                          [魔改] {img.label} · {img.recipeId} r{img.recipeRev}{' '}
                          · OS {img.osVersion} ({formatBytes(img.sizeBytes)})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {goldenBackups.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>
                        原厂全量母盘（刷回纯净原厂系统）
                      </SelectLabel>
                      {goldenBackups.map((g) => (
                        <SelectItem
                          key={g.backupDir}
                          value={`stock:${g.backupDir}`}
                        >
                          [原厂母盘]{' '}
                          {g.label
                            ? maskBackupId(g.label, privacyMode, knownSerials)
                            : maskBackupId(g.backupId, privacyMode, knownSerials)}{' '}
                          · OS {g.osVersion}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* 刷后动作模式选择卡 */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <button
              type="button"
              disabled={Boolean(busyLabel)}
              onClick={() => setPostFlashAction('switch-and-reboot')}
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all disabled:pointer-events-none disabled:opacity-50',
                postFlashAction === 'switch-and-reboot'
                  ? 'border-foreground/60 bg-accent/70 ring-1 ring-foreground/20 dark:border-zinc-200 dark:bg-zinc-900 dark:ring-zinc-300/40'
                  : 'border-border bg-muted/35 hover:border-ring/60',
              )}
            >
              <div
                className={cn(
                  'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border',
                  postFlashAction === 'switch-and-reboot'
                    ? 'border-border bg-background text-foreground dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100'
                    : 'border-border bg-muted text-muted-foreground',
                )}
              >
                <RefreshCw className="size-3.5" />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-foreground">
                  刷入并切槽重启（切换至新系统）
                </span>
                <span className="text-[11px] leading-relaxed text-muted-foreground">
                  物理回读 SHA-256 核验通过后自动执行{' '}
                  <code className="font-mono text-foreground/85">
                    update_engine --misc=other
                  </code>{' '}
                  重启切槽；进入词典笔桌面后系统自动完成固化。
                </span>
              </div>
            </button>

            <button
              type="button"
              disabled={Boolean(busyLabel)}
              onClick={() => setPostFlashAction('sync-standby-only')}
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all disabled:pointer-events-none disabled:opacity-50',
                postFlashAction === 'sync-standby-only'
                  ? 'border-emerald-500/70 bg-emerald-500/[0.08] ring-1 ring-emerald-500/30 dark:border-emerald-400/70'
                  : 'border-border bg-muted/35 hover:border-ring/60',
              )}
            >
              <div
                className={cn(
                  'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border',
                  postFlashAction === 'sync-standby-only'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'border-border bg-muted text-muted-foreground',
                )}
              >
                <ShieldCheck className="size-3.5" />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-foreground">
                  仅同步写入备用槽（不切槽 · 推荐双槽热备）
                </span>
                <span className="text-[11px] leading-relaxed text-muted-foreground">
                  将镜像 1:1 写入对侧闲置槽并完成物理回读校验，
                  <strong className="text-foreground">
                    不改 misc、不切槽、不重启
                  </strong>
                  ，使备用槽原地成为双保险热备槽。
                </span>
              </div>
            </button>
          </div>

          {/* 刷写执行按钮 + AlertDialog 高危二次确认 */}
          <div className="flex items-center gap-2">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  disabled={
                    Boolean(busyLabel) ||
                    !hasControl ||
                    !selectedFlashTarget ||
                    goldenBackups.length === 0 ||
                    (overview ? !activeSlotConfirmed : false)
                  }
                >
                  <Zap />
                  {postFlashAction === 'switch-and-reboot'
                    ? `开始刷入闲置槽 ${overview?.inactiveSlot ?? ''} 并切槽重启`
                    : `开始同步写入备用槽 ${overview?.inactiveSlot ?? ''}（不切槽）`}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    确认刷写对侧闲置系统槽{' '}
                    {overview
                      ? `${overview.inactiveSlot} (${overview.inactiveRootDev})`
                      : ''}
                    ？
                  </AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground">
                      <div>
                        即将把所选
                        <strong className="mx-1 text-foreground">
                          {isStockFlashTarget
                            ? '原厂全量母盘系统'
                            : '魔改派生系统镜像'}
                        </strong>
                        写入词典笔闲置分区：
                      </div>
                      <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-foreground/85">
                        <li>
                          当前正在运行的活动槽（
                          <code className="font-mono">
                            {overview?.activeSlot ?? '活动槽'}
                          </code>
                          ）与引导分区绝不会被修改；
                        </li>
                        <li>
                          写入完成后强制执行{' '}
                          <code className="font-mono">drop_caches</code>{' '}
                          从物理块设备全量回读核对 SHA-256；
                        </li>
                        <li>
                          {postFlashAction === 'switch-and-reboot'
                            ? '校验通过后将自动切槽并重启词典笔（切槽过程中请勿拔掉 USB）。'
                            : '校验通过后保持当前系统运行不变（不改 misc、不切槽、不重启）。'}
                        </li>
                      </ul>
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() =>
                      void onRunAction('刷写闲置系统槽', async () => {
                        onClearHardProgress();
                        setActiveHardJob('flash');
                        const source = isStockFlashTarget
                          ? ({
                              kind: 'golden-stock',
                              backupDir: selectedFlashTarget.slice(
                                'stock:'.length,
                              ),
                            } as const)
                          : ({
                              kind: 'derived-image',
                              imageId: selectedFlashTarget.slice(
                                'derived:'.length,
                              ),
                            } as const);
                        const res =
                          await desktopApi().flashImageToInactiveSlot({
                            source,
                            postFlashAction,
                          });
                        setLastFlashResult(res);
                        await onRefresh();
                        onNotice(
                          res.switchedAndRebooted
                            ? `闲置槽 ${res.targetSlot} 物理回读 SHA-256（${res.sha256.slice(0, 16)}…）校验通过，已下发切槽重启！`
                            : `备用槽 ${res.targetSlot} 热备同步与物理回读 SHA-256（${res.sha256.slice(0, 16)}…）校验完成（未切槽）！`,
                        );
                      })
                    }
                  >
                    确认开始刷写
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>

          {/* 刷写实时进度面板（派生进度显示在上方第 2 节内） */}
          {activeHardJob !== 'derive' && renderHardProgressBanner()}

          {lastFlashResult && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.08] p-3.5 text-xs text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <div className="leading-relaxed">
                <strong>最近刷写核验通过：</strong>目标槽{' '}
                <code className="font-mono">{lastFlashResult.targetSlot}</code>{' '}
                (
                <code className="font-mono">
                  {lastFlashResult.targetDevicePath}
                </code>
                ) ·{' '}
                <code className="font-mono">
                  {formatBytes(lastFlashResult.imageBytes)}
                </code>{' '}
                · 物理块设备回读 SHA-256{' '}
                <code className="font-mono break-all">
                  {lastFlashResult.sha256}
                </code>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ================= 4. 高级维护与底层调试折叠区 ================= */}
      {/* ==================== 4. 官方固件离线升级（母盘合成） ==================== */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-muted text-foreground">
                <ShieldCheck className="size-4" />
              </div>
              <div>
                <CardTitle className="text-[14.5px]">
                  4. 官方固件离线核验与母盘升级
                </CardTitle>
                <CardDescription className="text-xs">
                  可导入本地更新包，或由词典笔查询后下载到电脑；随后在主机端离线拆包核验（Secure Boot / FIT 签名 / 分区表 / 补丁基准），基于原厂母盘合成新版纯净母盘，不修改原母盘也不触碰真机。
                </CardDescription>
              </div>
            </div>
            <Badge variant="outline">离线核验 · Fail-Closed 门禁</Badge>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-3.5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">基线原厂母盘（Golden Stock）</Label>
              <Select
                value={otaBaseGoldenDir}
                onValueChange={(val) => {
                  setOtaBaseGoldenDir(val);
                  if (otaPackagePaths.length > 0) {
                    void onRunAction('重新核验官方固件包', async () => {
                      const report = await desktopApi().inspectOtaPackages(otaPackagePaths, val);
                      setOtaReport(report);
                    });
                  }
                }}
                disabled={Boolean(busyLabel) || goldenBackups.length === 0}
              >
                <SelectTrigger>
                  <SelectValue placeholder="请选择已校验的原厂全量母盘…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>原厂全量母盘</SelectLabel>
                    {goldenBackups.map((b) => (
                      <SelectItem key={b.backupDir} value={b.backupDir}>
                        OS {b.osVersion} · {b.label ?? maskBackupId(b.backupId, privacyMode)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">新母盘备注标签（可选）</Label>
              <Input
                value={otaLabel}
                onChange={(e) => setOtaLabel(e.target.value)}
                placeholder="留空自动命名为：官方 <版本>（由 <基线> 离线合成）"
                disabled={Boolean(busyLabel)}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(busyLabel) || goldenBackups.length === 0}
              onClick={() =>
                void onRunAction('导入并核验官方固件包', async () => {
                  const picked = await desktopApi().pickOtaPackageFiles();
                  if (picked.length === 0) return;
                  setOtaPackagePaths(picked);
                  setOtaProgress(null);
                  const report = await desktopApi().inspectOtaPackages(
                    picked,
                    otaBaseGoldenDir || undefined,
                  );
                  setOtaReport(report);
                  onNotice(
                    report.ok
                      ? `已通过全部安全与兼容性核验：${report.baseVersion ?? '?'} → ${report.targetVersion ?? '?'}`
                      : '固件包安全或兼容性核验未通过，请查看下方拦截项。',
                  );
                })
              }
            >
              <FolderSearch />
              选择官方更新包 (.img，可多选)…
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                Boolean(busyLabel) || goldenBackups.length === 0 || !snapshot.agent.reachable
              }
              onClick={() =>
                void onRunAction('从词典笔查询官方更新', async () => {
                  const offer = await desktopApi().checkOtaUpdate();
                  setOtaOffer(offer);
                  if (!offer) {
                    onNotice('当前未查到更新。结果取决于词典笔所在网络，不代表已是最新版本。');
                  }
                })
              }
            >
              <RefreshCw />
              从词典笔查询更新
            </Button>

            {otaPackagePaths.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={Boolean(busyLabel)}
                onClick={() => {
                  setOtaPackagePaths([]);
                  setOtaReport(null);
                  setOtaProgress(null);
                }}
              >
                <X />
                清空已选（{otaPackagePaths.length} 个）
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              disabled={
                Boolean(busyLabel) ||
                !otaBaseGoldenDir ||
                otaPackagePaths.length === 0 ||
                !otaReport?.ok
              }
              onClick={() =>
                void onRunAction('离线合成新版原厂母盘', async () => {
                  setOtaProgress(null);
                  const { result, snapshot: next } = await desktopApi().synthesizeOtaGoldenStock({
                    baseBackupDir: otaBaseGoldenDir,
                    packagePaths: otaPackagePaths,
                    label: otaLabel.trim() || undefined,
                  });
                  onSnapshotChange(next);
                  setSelectedGoldenDir(result.backupDir);
                  setOtaLabel('');
                  onNotice(
                    `已离线合成新版原厂母盘 OS ${result.manifest.osVersion}！现在可在上方「派生魔改镜像」中选中该母盘并刷入闲置槽。`,
                  );
                })
              }
            >
              <Sparkles />
              离线合成新版原厂母盘
            </Button>
          </div>

          <AlertDialog
            open={otaOffer !== null}
            onOpenChange={(open) => {
              if (!open) setOtaOffer(null);
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>下载官方更新包 {otaOffer?.targetVersion}？</AlertDialogTitle>
                <AlertDialogDescription>
                  将从 <span className="font-mono">{otaOffer?.host}</span> 下载{' '}
                  {formatBytes(otaOffer?.sizeBytes ?? 0)}{' '}
                  到电脑并自动离线核验，不会刷写词典笔。请确认域名可信。
                </AlertDialogDescription>
              </AlertDialogHeader>
              {otaOffer?.releaseNotes && (
                <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs text-muted-foreground">
                  {otaOffer.releaseNotes}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    const host = otaOffer?.host;
                    if (!host) return;
                    void onRunAction('下载并核验官方更新包', async () => {
                      setOtaProgress(null);
                      try {
                        const { packagePath, report } = await desktopApi().downloadOtaUpdate({
                          confirmedHost: host,
                          baseBackupDir: otaBaseGoldenDir || undefined,
                        });
                        setOtaPackagePaths([packagePath]);
                        setOtaReport(report);
                        onNotice(
                          report.ok
                            ? `更新包已下载并通过全部核验：${report.baseVersion ?? '?'} → ${report.targetVersion ?? '?'}`
                            : '更新包已下载，但安全或兼容性核验未通过，请查看下方拦截项。',
                        );
                      } finally {
                        setOtaDownload(null);
                      }
                    });
                  }}
                >
                  确认下载
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          {otaDownload && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/80 bg-muted/40 p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">
                  {otaDownload.phase === 'downloading' ? '正在下载更新包…' : '正在核验更新包…'}
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {formatBytes(otaDownload.receivedBytes)} / {formatBytes(otaDownload.totalBytes)}
                  </span>
                  {otaDownload.phase === 'downloading' && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void desktopApi().cancelOtaDownload()}
                    >
                      <X />
                      取消
                    </Button>
                  )}
                </div>
              </div>
              <Progress
                value={Math.round((otaDownload.receivedBytes / otaDownload.totalBytes) * 100)}
              />
            </div>
          )}

          {otaProgress && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/80 bg-muted/40 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">{otaProgress.message}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {otaProgress.stepIndex}/{otaProgress.totalSteps}
                </span>
              </div>
              <Progress
                value={Math.min(
                  100,
                  Math.round((otaProgress.stepIndex / Math.max(1, otaProgress.totalSteps)) * 100),
                )}
              />
            </div>
          )}

          {otaReport && (
            <div className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-muted/30 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  {otaReport.ok ? (
                    <CheckCircle2 className="size-4 text-emerald-500" />
                  ) : (
                    <ShieldAlert className="size-4 text-destructive" />
                  )}
                  <span>
                    离线核验结果：{otaReport.baseVersion ?? '?'} → {otaReport.targetVersion ?? '?'}
                    （{otaReport.packages.length} 个包）
                  </span>
                </div>
                <Badge variant={otaReport.ok ? 'success' : 'danger'}>
                  {otaReport.ok ? '全部门禁通过，可安全合成' : '安全或兼容性拦截'}
                </Badge>
              </div>

              <div className="flex flex-col gap-1.5">
                {otaReport.checks.map((chk) => (
                  <div
                    key={chk.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-background/80 px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex items-start gap-2">
                      {chk.passed ? (
                        <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                      ) : (
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                      )}
                      <div>
                        <div className="font-medium text-foreground">{chk.label}</div>
                        <div className="text-[11px] text-muted-foreground">{chk.detail}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <Card>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-muted/45"
            >
              <div className="flex items-center gap-2.5">
                <div className="flex size-7 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                  <Wrench className="size-3.5" />
                </div>
                <div>
                  <div className="text-[13px] font-semibold text-foreground">
                    5. 高级维护与底层调试选项
                  </div>
                  <div className="text-[11.5px] text-muted-foreground">
                    misc 原始账本字段 · 自定义 ARMv7 Agent 热替换 · 手动切槽重启
                  </div>
                </div>
              </div>
              <ChevronDown
                className={cn(
                  'size-4 text-muted-foreground transition-transform duration-200',
                  advancedOpen && 'rotate-180',
                )}
              />
            </button>
          </CollapsibleTrigger>

          <CollapsibleContent>
            <CardContent className="flex flex-col gap-3.5 border-t border-border/70 pt-4">
              {overview && (
                <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/35 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      misc 分区 A/B 引导账本原始计数
                    </span>
                    <Badge
                      variant={
                        overview.abState.crcValid ? 'success' : 'warning'
                      }
                    >
                      CRC32{' '}
                      {overview.abState.crcValid
                        ? '有效'
                        : '未初始化 / 不一致'}
                    </Badge>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-background/80 p-2.5">
                      <span className="text-[11px] text-muted-foreground">
                        slot.[0] (_a / mmcblk0p12)
                      </span>
                      <span className="font-mono text-xs text-foreground">
                        P={overview.abState.slotA.priority} · tries=
                        {overview.abState.slotA.triesRemaining} · ok=
                        {overview.abState.slotA.successfulBoot}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-background/80 p-2.5">
                      <span className="text-[11px] text-muted-foreground">
                        slot.[1] (_b / mmcblk0p13)
                      </span>
                      <span className="font-mono text-xs text-foreground">
                        P={overview.abState.slotB.priority} · tries=
                        {overview.abState.slotB.triesRemaining} · ok=
                        {overview.abState.slotB.successfulBoot}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-background/80 p-2.5">
                      <span className="text-[11px] text-muted-foreground">
                        last_boot
                      </span>
                      <span className="font-mono text-xs text-foreground">
                        {overview.abState.lastBoot ?? 'null'}{' '}
                        {overview.abState.lastBoot === 0
                          ? '(_a)'
                          : overview.abState.lastBoot === 1
                            ? '(_b)'
                            : ''}
                      </span>
                    </div>
                  </div>

                  {!activeSlotConfirmed && (
                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={Boolean(busyLabel) || !hasControl}
                        onClick={() =>
                          void onRunAction('应急固化当前槽位', async () => {
                            const next = await desktopApi().confirmActiveSlot();
                            onSnapshotChange(next);
                            onNotice(
                              '已执行 update_engine --misc=now 固化当前活动槽。',
                            );
                          })
                        }
                      >
                        <CheckCircle2 />
                        应急固化当前活动槽 (--misc=now)
                      </Button>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
                <span className="text-xs font-semibold text-foreground">
                  热替换 /userdisk/ydopen/bin/ydopen-agent 与底层控制指令
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={Boolean(busyLabel) || !hasControl}
                    onClick={() =>
                      void onRunAction('热部署内置 Agent', async () => {
                        const next = await desktopApi().hotUpdateAgent();
                        onSnapshotChange(next);
                        onNotice(
                          '已将桌面端内置 ydopen-agent 热更新至 /userdisk/ydopen/bin/！',
                        );
                      })
                    }
                  >
                    <Zap />
                    热部署内置 ydopen-agent (v{YDOPEN_BUNDLED_AGENT_VERSION})
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={Boolean(busyLabel) || !hasControl}
                    onClick={() =>
                      void onRunAction('热替换自定义 Agent', async () => {
                        const res = await desktopApi().pickAndHotUpdateAgent();
                        onSnapshotChange(res.snapshot);
                        if (res.updated) {
                          onNotice(
                            '自定义 ARMv7 ydopen-agent 已通过 ELF 头校验并完成热替换！',
                          );
                        }
                      })
                    }
                  >
                    <Cpu />
                    选择自定义 ARMv7 ydopen-agent 热替换…
                  </Button>

                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={Boolean(busyLabel) || !hasControl}
                      >
                        <RefreshCw />
                        手动切换至对侧系统槽并重启 (--misc=other)
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          确认手动执行切槽并重启？
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          将下发{' '}
                          <code className="font-mono text-foreground">
                            update_engine --misc=other
                          </code>{' '}
                          并立即重启词典笔尝试引导对侧系统槽。若对侧槽启动异常，U-Boot 试启动计数耗尽后将自动回退当前稳定槽。
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() =>
                            void onRunAction('手动切槽重启', async () => {
                              await desktopApi().switchSlotAndReboot();
                              onNotice(
                                '已下发 --misc=other 切槽重启指令，请等待词典笔重启完成。',
                              );
                            })
                          }
                        >
                          确认切槽重启
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </div>
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
    </div>
  );
}
