import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  TerminalSquare,
  Trash2,
  Usb,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  AdbAuthorizedKeyEntry,
  AppSnapshot,
  LocalAdbPublicKey,
  LocalSshPublicKey,
  SshAuthorizedKeyEntry,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { MiniappWhitelistGuardCard } from '../components/MiniappWhitelistGuardCard.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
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
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import { Switch } from '../components/ui/switch.js';
import {
  maskFingerprint,
  maskIp,
  maskSshCommand,
  maskSshComment,
  maskSshKeyPreview,
} from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';

export interface SystemServicesModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}

export function SystemServicesModule({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: SystemServicesModuleProps) {
  const [localKeys, setLocalKeys] = useState<LocalSshPublicKey[]>([]);
  const [deviceKeys, setDeviceKeys] = useState<SshAuthorizedKeyEntry[]>([]);
  const [customKeyInput, setCustomKeyInput] = useState<string>('');
  const [localAdbKeys, setLocalAdbKeys] = useState<LocalAdbPublicKey[]>([]);
  const [deviceAdbKeys, setDeviceAdbKeys] = useState<AdbAuthorizedKeyEntry[]>([]);
  const [customAdbKeyInput, setCustomAdbKeyInput] = useState<string>('');
  const [copiedSsh, setCopiedSsh] = useState<boolean>(false);
  const [confirmStopAdbOpen, setConfirmStopAdbOpen] = useState<boolean>(false);
  const { privacyMode } = usePrivacy();

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const wifiIps = snapshot.agent.ssh?.wifiIps ?? [];
  const primaryIp = wifiIps[0] ?? null;
  const sshPort = snapshot.agent.ssh?.port ?? 22;
  const primarySshCmd = primaryIp
    ? sshPort === 22
      ? `ssh root@${primaryIp}`
      : `ssh -p ${sshPort} root@${primaryIp}`
    : null;

  const loadSshKeys = useCallback(async () => {
    const locals = await desktopApi().listLocalSshPublicKeys().catch(() => []);
    setLocalKeys(locals);
    if (hasControl) {
      const remote = await desktopApi().listDeviceSshKeys().catch(() => []);
      setDeviceKeys(remote);
    } else {
      setDeviceKeys([]);
    }
  }, [hasControl]);

  const loadAdbKeys = useCallback(async () => {
    const locals = await desktopApi().listLocalAdbPublicKeys().catch(() => []);
    setLocalAdbKeys(locals);
    if (snapshot.agent.reachable) {
      const remote = await desktopApi()
        .listDeviceAdbKeys()
        .catch(() => ({ keys: [], writablePath: '', fallbackPath: '' }));
      setDeviceAdbKeys(remote.keys);
    } else {
      setDeviceAdbKeys([]);
    }
  }, [snapshot.agent.reachable]);

  useEffect(() => {
    void loadSshKeys();
    void loadAdbKeys();
  }, [loadSshKeys, loadAdbKeys]);

  const authorizedKeyIds = new Set(deviceKeys.map((k) => k.keyId));
  const authorizedAdbBodies = new Set(
    deviceAdbKeys.map((k) => k.key.split(/\s+/)[0] ?? '').filter(Boolean),
  );

  return (
    <div className="flex flex-col gap-4">
      {/* 1. OpenSSH 远程服务与免密公钥管理 */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-emerald-600 dark:text-emerald-400">
              <TerminalSquare className="size-4" />
            </div>
            <div>
              <CardTitle>OpenSSH 远程服务与免密公钥</CardTitle>
              <CardDescription>
                系统服务配置位于 <code className="font-mono">/userdisk/ydopen/config/</code>，由{' '}
                <code className="font-mono">ydopen-agent</code> 持续对账守护
              </CardDescription>
            </div>
          </div>

          {snapshot.agent.ssh ? (
            <Badge
              variant={
                snapshot.agent.ssh.active
                  ? snapshot.agent.ssh.running
                    ? 'success'
                    : 'warning'
                  : 'secondary'
              }
            >
              {snapshot.agent.ssh.active
                ? snapshot.agent.ssh.running
                  ? `运行中 · PID ${snapshot.agent.ssh.pid} · Port ${sshPort}${
                      snapshot.agent.ssh.enabled ? ' · 守护中' : ''
                    }`
                  : '守护对账拉起中…'
                : snapshot.agent.ssh.enabled
                  ? '已临时停止（下次开机自启）'
                  : '已停止'}
            </Badge>
          ) : (
            <Badge variant="secondary">需 Agent 在线</Badge>
          )}
        </CardHeader>

        <CardContent className="flex flex-col gap-4 pt-4">
          {snapshot.agent.reachable && snapshot.agent.ssh ? (
            <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/40 p-3.5">
              {/* systemd 式双开关控制条（唯一事实来源：ssh.enabled 与 ssh.active） */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background/80 px-3 py-2.5">
                  <div className="flex flex-col gap-0.5">
                    <Label
                      htmlFor="ssh-service-enabled-switch"
                      className="cursor-pointer text-xs font-semibold text-foreground"
                    >
                      系统服务（开机自启 + 守护）
                    </Label>
                    <span className="text-[11px] text-muted-foreground">
                      开机自动拉起 <code className="font-mono">sshd</code> 并在被外部终止时自动恢复
                    </span>
                  </div>
                  <Switch
                    id="ssh-service-enabled-switch"
                    checked={snapshot.agent.ssh.enabled}
                    disabled={Boolean(busyLabel)}
                    onCheckedChange={(nextEnabled) =>
                      void onRunAction(
                        nextEnabled ? '开启 SSH 系统服务' : '关闭 SSH 系统服务',
                        async () => {
                          const next = await desktopApi().controlSsh(
                            nextEnabled ? 'enable' : 'disable',
                            nextEnabled,
                          );
                          onSnapshotChange(next);
                        },
                      )
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background/80 px-3 py-2.5">
                  <div className="flex flex-col gap-0.5">
                    <Label
                      htmlFor="ssh-service-active-switch"
                      className="cursor-pointer text-xs font-semibold text-foreground"
                    >
                      {snapshot.agent.ssh.enabled
                        ? '当前服务状态 (service start / stop)'
                        : '当前服务运行开关'}
                    </Label>
                    <span className="text-[11px] text-muted-foreground">
                      {snapshot.agent.ssh.enabled
                        ? '关闭即暂停守护并停止服务，下次开机仍自动恢复'
                        : '系统服务已关闭，开关直接控制当前会话 OpenSSH 启停'}
                    </span>
                  </div>
                  <Switch
                    id="ssh-service-active-switch"
                    checked={snapshot.agent.ssh.active}
                    disabled={Boolean(busyLabel)}
                    onCheckedChange={(nextActive) =>
                      void onRunAction(
                        nextActive ? '启动 OpenSSH 服务' : '停止 OpenSSH 服务',
                        async () => {
                          const next = await desktopApi().controlSsh(
                            nextActive ? 'start' : 'stop',
                          );
                          onSnapshotChange(next);
                        },
                      )
                    }
                  />
                </div>
              </div>

              {snapshot.agent.ssh.lastError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  <span>最近一次对账异常：{snapshot.agent.ssh.lastError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-3">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] text-muted-foreground">Wi-Fi SSH 地址</span>
                    {primarySshCmd ? (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(primarySshCmd);
                          setCopiedSsh(true);
                          onNotice(
                            privacyMode
                              ? '已复制 SSH 命令'
                              : `已复制 SSH 命令：${primarySshCmd}`,
                          );
                          window.setTimeout(() => setCopiedSsh(false), 1800);
                        }}
                        className="inline-flex w-fit cursor-pointer items-center gap-1.5 font-mono text-xs text-foreground transition-colors hover:text-sky-600 dark:hover:text-sky-300"
                      >
                        <span>{maskSshCommand(primarySshCmd, privacyMode)}</span>
                        {copiedSsh ? (
                          <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="size-3 text-muted-foreground" />
                        )}
                      </button>
                    ) : (
                      <span className="font-mono text-xs text-muted-foreground">
                        未连接 Wi-Fi
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] text-muted-foreground">
                      Ed25519 主机指纹
                    </span>
                    <span className="max-w-xs truncate font-mono text-xs text-foreground/85">
                      {snapshot.agent.ssh.hostKeyFingerprint
                        ? maskFingerprint(
                            snapshot.agent.ssh.hostKeyFingerprint,
                            privacyMode,
                          )
                        : '—'}
                    </span>
                  </div>
                </div>

                {primaryIp && snapshot.agent.ssh.running && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busyLabel)}
                    onClick={() =>
                      void onRunAction('打开 SSH 终端', async () => {
                        await desktopApi().openSshTerminal(primaryIp, sshPort);
                      })
                    }
                  >
                    <Terminal />
                    打开本机终端连接 ({maskIp(primaryIp, privacyMode)})
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-border/80 bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
              {hasControl
                ? '当前处于 ADB root 维护模式（ydopen-agent 尚未运行）；您仍可在下方预先注入免密公钥，刷入硬化系统开机后立即生效。'
                : '连接词典笔后即可在线启停 OpenSSH 服务并管理免密公钥。'}
            </div>
          )}

          {/* 公钥注入与管理面板 */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {/* 左列：本机公钥扫描 */}
            <div className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <KeyRound className="size-3.5 text-muted-foreground" />
                  本机 SSH 公钥 (~/.ssh/*.pub)
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={Boolean(busyLabel)}
                  onClick={() => void loadSshKeys()}
                >
                  <RefreshCw />
                  重新扫描
                </Button>
              </div>

              {localKeys.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">
                  未在本机 <code className="font-mono">~/.ssh/</code> 下找到{' '}
                  <code className="font-mono">*.pub</code>，可在右侧手动粘贴。
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {localKeys.map((lk) => {
                    const alreadyAdded = authorizedKeyIds.has(lk.keyId);
                    return (
                      <div
                        key={lk.keyId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="secondary" className="font-mono">
                              {lk.fileName}
                            </Badge>
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {lk.keyType}
                            </span>
                          </div>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {maskSshKeyPreview(lk.keyPreview, privacyMode)}
                            {lk.comment
                              ? ` · ${maskSshComment(lk.comment, privacyMode)}`
                              : ''}
                          </span>
                        </div>

                        {alreadyAdded ? (
                          <Badge variant="success">已授权</Badge>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            disabled={Boolean(busyLabel) || !hasControl}
                            onClick={() =>
                              void onRunAction(
                                `注入公钥 ${lk.fileName}`,
                                async () => {
                                  const updated =
                                    await desktopApi().addDeviceSshKey(
                                      lk.publicKey,
                                    );
                                  setDeviceKeys(updated);
                                  const nextSnap =
                                    await desktopApi().getSnapshot();
                                  onSnapshotChange(nextSnap);
                                  onNotice(
                                    `已将本机 ${lk.fileName} 免密公钥注入词典笔！`,
                                  );
                                },
                              )
                            }
                          >
                            <Plus />
                            注入免密
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 右列：词典笔已授权公钥 + 手动粘贴 */}
            <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    词典笔已授权公钥 (authorized_keys)
                  </span>
                  <Badge variant="outline" className="font-mono">
                    {deviceKeys.length} 把
                  </Badge>
                </div>

                {!hasControl ? (
                  <div className="py-3 text-xs text-muted-foreground">
                    连接词典笔后显示已写入设备的公钥清单。
                  </div>
                ) : deviceKeys.length === 0 ? (
                  <div className="py-3 text-xs text-muted-foreground">
                    当前未配置免密公钥（SSH 登录走系统 root 密码）。
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {deviceKeys.map((dk) => (
                      <div
                        key={dk.keyId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-mono text-xs text-foreground">
                              {dk.comment
                                ? maskSshComment(dk.comment, privacyMode)
                                : dk.keyType}
                            </span>
                            {dk.tunnelOnly && (
                              <Badge variant="info" className="h-4 px-1.5 text-[10px]">
                                无线隧道专用
                              </Badge>
                            )}
                          </div>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {dk.keyType} ·{' '}
                            {maskSshKeyPreview(dk.keyPreview, privacyMode)}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={Boolean(busyLabel)}
                          className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                          onClick={() =>
                            void onRunAction('移除 SSH 公钥', async () => {
                              const updated =
                                await desktopApi().removeDeviceSshKey(dk.keyId);
                              setDeviceKeys(updated);
                              const nextSnap = await desktopApi().getSnapshot();
                              onSnapshotChange(nextSnap);
                              onNotice('已从词典笔移除该公钥');
                            })
                          }
                        >
                          <Trash2 />
                          移除
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 border-t border-border/70 pt-2.5">
                <Input
                  className="h-7 flex-1 font-mono text-[11.5px]"
                  placeholder="粘贴单行公钥（ssh-ed25519 AAAA...）"
                  value={customKeyInput}
                  disabled={Boolean(busyLabel) || !hasControl}
                  onChange={(e) => setCustomKeyInput(e.target.value)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  className="h-7"
                  disabled={
                    Boolean(busyLabel) || !hasControl || !customKeyInput.trim()
                  }
                  onClick={() =>
                    void onRunAction('添加 SSH 公钥', async () => {
                      const updated =
                        await desktopApi().addDeviceSshKey(customKeyInput);
                      setDeviceKeys(updated);
                      setCustomKeyInput('');
                      const nextSnap = await desktopApi().getSnapshot();
                      onSnapshotChange(nextSnap);
                      onNotice('已添加 SSH 免密登录公钥');
                    })
                  }
                >
                  <Plus />
                  添加
                </Button>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 2. USB ADB 与 RSA 公钥认证系统服务 */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
              <Usb className="size-4" />
            </div>
            <div>
              <CardTitle>USB ADB 调试与 RSA 公钥认证</CardTitle>
              <CardDescription>
                由 <code className="font-mono">ydopen-agent</code> 原生接管 ConfigFS USB 复合通道并运行开源{' '}
                <code className="font-mono">ydopen-adbd</code>
              </CardDescription>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {snapshot.agent.usb && (
              <Badge variant="success">ydopen-adbd · RSA 认证</Badge>
            )}
            <Badge
              variant={
                snapshot.agent.usb?.adbActive
                  ? snapshot.agent.usb.adbRunning
                    ? 'success'
                    : 'info'
                  : 'secondary'
              }
            >
              {snapshot.agent.usb
                ? snapshot.agent.usb.adbActive
                  ? snapshot.agent.usb.adbRunning
                    ? 'MTP + ADB 双通道在线'
                    : snapshot.agent.usb.usbAttached
                      ? 'ADB 对账重绑中…'
                      : 'ADB 已启用（待插线）'
                  : '仅 MTP（ADB 已停用）'
                : '需 Agent 在线'}
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="pt-4">
          {snapshot.agent.reachable && snapshot.agent.usb ? (
            <div className="flex flex-col gap-3">
              {/* Unit A: USB ADB 调试服务（ydopen-adbd） */}
              <div className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-muted/40 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Usb className="size-3.5 text-sky-600 dark:text-sky-400" />
                    USB ADB 调试通道（ydopen-adbd）
                  </span>
                  <Badge
                    variant={
                      snapshot.agent.usb.adbActive
                        ? snapshot.agent.usb.adbRunning
                          ? 'success'
                          : 'info'
                        : 'secondary'
                    }
                  >
                    {snapshot.agent.usb.adbActive
                      ? snapshot.agent.usb.adbRunning
                        ? snapshot.agent.usb.adbEnabled
                          ? '运行中 · 守护中'
                          : '运行中'
                        : '对账中…'
                      : snapshot.agent.usb.adbEnabled
                        ? '临时停用 · 开机自启'
                        : '已停用'}
                  </Badge>
                </div>

                <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background/80 px-3 py-2">
                    <div className="flex flex-col gap-0.5">
                      <Label
                        htmlFor="usb-adb-service-enabled"
                        className="cursor-pointer text-xs font-medium text-foreground"
                      >
                        系统服务（开机自启 + 守护）
                      </Label>
                      <span className="text-[11px] text-muted-foreground">
                        免去重启后在「法律监管」连点 15 次
                      </span>
                    </div>
                    <Switch
                      id="usb-adb-service-enabled"
                      checked={snapshot.agent.usb.adbEnabled}
                      disabled={Boolean(busyLabel)}
                      onCheckedChange={(nextEnabled) =>
                        void onRunAction(
                          nextEnabled ? '开启 ADB 系统服务' : '关闭 ADB 系统服务',
                          async () => {
                            const next = await desktopApi().controlUsb({
                              action: nextEnabled
                                ? 'adb_service_enable'
                                : 'adb_service_disable',
                            });
                            onSnapshotChange(next);
                          },
                        )
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background/80 px-3 py-2">
                    <div className="flex flex-col gap-0.5">
                      <Label
                        htmlFor="usb-adb-service-active"
                        className="cursor-pointer text-xs font-medium text-foreground"
                      >
                        {snapshot.agent.usb.adbEnabled
                          ? '当前服务状态 (service start / stop)'
                          : '当前服务运行开关'}
                      </Label>
                      <span className="text-[11px] text-muted-foreground">
                        {snapshot.agent.usb.adbEnabled
                          ? '停用将立即切回纯 MTP，下次开机自动恢复'
                          : '直接控制当前 USB 复合描述符中的 ADB 接口'}
                      </span>
                    </div>
                    <Switch
                      id="usb-adb-service-active"
                      checked={snapshot.agent.usb.adbActive}
                      disabled={Boolean(busyLabel)}
                      onCheckedChange={(nextActive) => {
                        if (!nextActive) {
                          setConfirmStopAdbOpen(true);
                          return;
                        }
                        void onRunAction('启动 USB ADB 服务', async () => {
                          const next = await desktopApi().controlUsb({
                            action: 'adb_start',
                          });
                          onSnapshotChange(next);
                        });
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* ADB RSA 公钥授权管理（面向 ydopen-adbd） */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-muted/35 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <KeyRound className="size-3.5 text-sky-600 dark:text-sky-400" />
                      本机 ADB 公钥（内置 + 可选外部）
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={Boolean(busyLabel)}
                      onClick={() => void loadAdbKeys()}
                    >
                      <RefreshCw />
                      重扫
                    </Button>
                  </div>

                  {localAdbKeys.length === 0 ? (
                    <div className="py-2 text-xs text-muted-foreground">
                      未检测到本机 <code className="font-mono">adbkey.pub</code>（首次部署或热更新 Agent 时会自动在{' '}
                      <code className="font-mono">$YDOPEN_HOME/adb/</code> 生成）。
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {localAdbKeys.map((lk) => {
                        const body = lk.key.split(/\s+/)[0] ?? '';
                        const injected = authorizedAdbBodies.has(body);
                        return (
                          <div
                            key={lk.filePath}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
                          >
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-mono text-xs text-foreground">
                                  {lk.source === 'ydopen-home'
                                    ? 'YDOpen 内置 adbkey.pub'
                                    : '外部 ~/.android/adbkey.pub'}
                                </span>
                                <Badge variant="outline" className="text-[10px]">
                                  {lk.source === 'ydopen-home' ? '内置' : '外部终端'}
                                </Badge>
                              </div>
                              <span className="truncate font-mono text-[11px] text-muted-foreground">
                                {maskSshKeyPreview(lk.keyPreview, privacyMode)}
                                {lk.comment
                                  ? ` · ${maskSshComment(lk.comment, privacyMode)}`
                                  : ''}
                              </span>
                            </div>
                            {injected ? (
                              <Badge variant="success">已授权</Badge>
                            ) : (
                              <Button
                                type="button"
                                variant="secondary"
                                size="xs"
                                disabled={Boolean(busyLabel)}
                                onClick={() =>
                                  void onRunAction('授权 ADB 公钥', async () => {
                                    const updated = await desktopApi().addDeviceAdbKey(
                                      lk.key,
                                    );
                                    setDeviceAdbKeys(updated.keys);
                                    const nextSnap = await desktopApi().getSnapshot();
                                    onSnapshotChange(nextSnap);
                                    onNotice('已写入词典笔 ADB 授权公钥');
                                  })
                                }
                              >
                                <Plus />
                                授权写入
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        词典笔已授权 ADB 公钥 (adb_keys)
                      </span>
                      <Badge variant="outline" className="font-mono">
                        {deviceAdbKeys.length} 把
                      </Badge>
                    </div>

                    {deviceAdbKeys.length === 0 ? (
                      <div className="py-2 text-xs text-muted-foreground">
                        当前未写入 ADB 公钥（可从左侧一键授权或热更新 Agent 自动同步）。
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {deviceAdbKeys.map((dk) => {
                          const body = dk.key.split(/\s+/)[0] ?? dk.key;
                          const preview =
                            body.length > 24
                              ? `${body.slice(0, 12)}…${body.slice(-10)}`
                              : body;
                          const isReadOnly = dk.source === 'rootfs-fallback';
                          return (
                            <div
                              key={`${dk.source}-${body.slice(0, 24)}`}
                              className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
                            >
                              <div className="flex min-w-0 flex-col gap-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate font-mono text-xs text-foreground">
                                    {dk.comment
                                      ? maskSshComment(dk.comment, privacyMode)
                                      : 'ADB RSA-2048 公钥'}
                                  </span>
                                  {isReadOnly && (
                                    <Badge variant="outline" className="text-[10px]">
                                      只读保底
                                    </Badge>
                                  )}
                                </div>
                                <span className="truncate font-mono text-[11px] text-muted-foreground">
                                  {maskSshKeyPreview(preview, privacyMode)}
                                </span>
                              </div>
                              {!isReadOnly && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={Boolean(busyLabel)}
                                  className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                                  onClick={() =>
                                    void onRunAction('移除 ADB 公钥', async () => {
                                      const updated =
                                        await desktopApi().removeDeviceAdbKey(dk.key);
                                      setDeviceAdbKeys(updated.keys);
                                      const nextSnap = await desktopApi().getSnapshot();
                                      onSnapshotChange(nextSnap);
                                      onNotice('已从词典笔移除该 ADB 公钥');
                                    })
                                  }
                                >
                                  <Trash2 />
                                  移除
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 border-t border-border/70 pt-2.5">
                    <Input
                      className="h-7 flex-1 font-mono text-[11.5px]"
                      placeholder="粘贴单行 adbkey.pub 公钥"
                      value={customAdbKeyInput}
                      disabled={Boolean(busyLabel)}
                      onChange={(e) => setCustomAdbKeyInput(e.target.value)}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      className="h-7"
                      disabled={Boolean(busyLabel) || !customAdbKeyInput.trim()}
                      onClick={() =>
                        void onRunAction('添加 ADB 公钥', async () => {
                          const updated =
                            await desktopApi().addDeviceAdbKey(customAdbKeyInput);
                          setDeviceAdbKeys(updated.keys);
                          setCustomAdbKeyInput('');
                          const nextSnap = await desktopApi().getSnapshot();
                          onSnapshotChange(nextSnap);
                          onNotice('已添加 ADB 授权公钥');
                        })
                      }
                    >
                      <Plus />
                      添加
                    </Button>
                  </div>
                </div>
              </div>

              {snapshot.agent.usb.lastError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  <span>最近一次 USB 对账异常：{snapshot.agent.usb.lastError}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              连接已硬化词典笔（<code className="mx-1 font-mono">ydopen-agent</code> 在线）后可配置 USB ADB 与 RSA 授权公钥
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirmStopAdbOpen} onOpenChange={setConfirmStopAdbOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认停止当前 USB ADB 服务？</AlertDialogTitle>
            <AlertDialogDescription>
              停止当前 USB ADB（<code className="font-mono text-foreground">service stop</code>）后，词典笔将立即切回纯 MTP 模式，本电脑当前的 USB 有线连接会随之断开。
              {snapshot.agent.usb?.adbEnabled
                ? '由于「系统服务」仍处于开启状态，下次重启词典笔时会自动恢复 USB ADB；您也可随时在词典笔屏幕打开 Ydopen 应用重新启动 ADB。'
                : '当前「系统服务」处于关闭状态，断开后需在词典笔屏幕打开 Ydopen 应用（或在「法律监管」连点 15 次）才能重新开启 ADB。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                void onRunAction('停止 USB ADB 服务', async () => {
                  const next = await desktopApi().controlUsb({
                    action: 'adb_stop',
                  });
                  onSnapshotChange(next);
                  onNotice('已停止词典笔当前 USB ADB 服务（切回纯 MTP 模式）');
                })
              }
            >
              确认停止 ADB
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 3. 自制应用防清退保护系统服务 */}
      <MiniappWhitelistGuardCard
        snapshot={snapshot}
        busyLabel={busyLabel}
        idPrefix="services"
        onRunAction={onRunAction}
        onSnapshotChange={onSnapshotChange}
        onNotice={onNotice}
      />
    </div>
  );
}
