import { AlertTriangle, TerminalSquare, Usb } from 'lucide-react';
import { useState } from 'react';
import type { AppSnapshot } from '../../shared/ipc.js';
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
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.js';
import { Label } from '../components/ui/label.js';
import { Switch } from '../components/ui/switch.js';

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
  const [confirmStopAdbOpen, setConfirmStopAdbOpen] = useState<boolean>(false);

  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const sshPort = snapshot.agent.ssh?.port ?? 22;

  return (
    <div className="flex flex-col gap-4">
      {/* 1. OpenSSH */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-emerald-600 dark:text-emerald-400">
              <TerminalSquare className="size-4" />
            </div>
            <div>
              <CardTitle>OpenSSH 远程登录</CardTitle>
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

            </div>
          ) : (
            <div className="rounded-lg border border-border/80 bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
              {hasControl
                ? '当前处于 ADB root 维护模式（ydopen-agent 尚未运行）；Agent 在线后即可启停 OpenSSH 服务。登录公钥可在「连接与授权」中预先注入。'
                : '连接词典笔后即可启停 OpenSSH 服务。'}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 2. USB ADB */}
      <Card>
        <CardHeader className="border-b border-border/70 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
              <Usb className="size-4" />
            </div>
            <div>
              <CardTitle>USB ADB 调试</CardTitle>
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

              {snapshot.agent.usb.lastError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  <span>最近一次 USB 对账异常：{snapshot.agent.usb.lastError}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
              连接已硬化词典笔（<code className="mx-1 font-mono">ydopen-agent</code> 在线）后可启停 USB ADB 服务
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
