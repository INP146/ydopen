import { AlertTriangle, ShieldCheck } from 'lucide-react';
import type { AppSnapshot } from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { cn } from '../lib/utils.js';
import { Badge } from './ui/badge.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './ui/card.js';
import { Label } from './ui/label.js';
import { Switch } from './ui/switch.js';

export interface MiniappWhitelistGuardCardProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  idPrefix: string;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}

export function MiniappWhitelistGuardCard({
  snapshot,
  busyLabel,
  idPrefix,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: MiniappWhitelistGuardCardProps) {
  const guard = snapshot.agent.miniappGuard;
  const agentOnline = snapshot.agent.reachable;
  const adbRootOnly = !agentOnline && snapshot.root.authenticated;

  const badgeNode = guard ? (
    <Badge
      variant={
        guard.active
          ? guard.flagPresent
            ? 'success'
            : 'warning'
          : 'secondary'
      }
    >
      {guard.active
        ? guard.flagPresent
          ? `保护生效中${agentOnline && guard.enabled ? ' · 守护中' : ''}`
          : '守护对账写入中…'
        : agentOnline && guard.enabled
          ? '已临时暂停（下次开机恢复）'
          : '已关闭（原厂将联网清退）'}
    </Badge>
  ) : (
    <Badge variant="secondary">待连接设备</Badge>
  );

  return (
    <Card>
      <CardHeader className="border-b border-border/70 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/70',
              guard?.active ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground',
            )}
          >
            <ShieldCheck className="size-4" />
          </div>
          <div>
            <CardTitle>自制应用防清退保护</CardTitle>
            <CardDescription>
              维护 <code className="font-mono">/userdata/.disable_app_whitelist_clean</code>，拦截原厂桌面联网拉取云端白名单静默卸载自制{' '}
              <code className="font-mono">.amr</code> 应用
            </CardDescription>
          </div>
        </div>

        {badgeNode}
      </CardHeader>

      <CardContent className="flex flex-col gap-3 pt-4">
        {agentOnline && guard ? (
          <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/40 p-3.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background/80 px-3 py-2.5">
                <div className="flex flex-col gap-0.5">
                  <Label
                    htmlFor={`${idPrefix}-guard-enabled-switch`}
                    className="cursor-pointer text-xs font-semibold text-foreground"
                  >
                    系统服务（开机自启 + 守护）
                  </Label>
                  <span className="text-[11px] text-muted-foreground">
                    开机及后台每 2s 对账守护标记文件，防止标记丢失导致应用被删
                  </span>
                </div>
                <Switch
                  id={`${idPrefix}-guard-enabled-switch`}
                  checked={guard.enabled}
                  disabled={Boolean(busyLabel)}
                  onCheckedChange={(nextEnabled) =>
                    void onRunAction(
                      nextEnabled ? '开启防清退系统服务' : '关闭防清退系统服务',
                      async () => {
                        const next = await desktopApi().controlMiniappGuard(
                          nextEnabled ? 'enable' : 'disable',
                        );
                        onSnapshotChange(next);
                        onNotice(
                          nextEnabled
                            ? '已开启自制应用防清退系统服务（开机自启并持续守护）'
                            : '已关闭防清退开机自启（当前运行状态保持不变）',
                        );
                      },
                    )
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background/80 px-3 py-2.5">
                <div className="flex flex-col gap-0.5">
                  <Label
                    htmlFor={`${idPrefix}-guard-active-switch`}
                    className="cursor-pointer text-xs font-semibold text-foreground"
                  >
                    {guard.enabled
                      ? '当前保护状态 (service start / stop)'
                      : '当前防清退保护开关'}
                  </Label>
                  <span className="text-[11px] text-muted-foreground">
                    {guard.enabled
                      ? '关闭即移除豁免标记恢复原厂白名单清理，下次开机仍自动恢复保护'
                      : '开启即写入豁免标记文件，关闭即移除文件恢复原厂云端白名单策略'}
                  </span>
                </div>
                <Switch
                  id={`${idPrefix}-guard-active-switch`}
                  checked={guard.active}
                  disabled={Boolean(busyLabel)}
                  onCheckedChange={(nextActive) =>
                    void onRunAction(
                      nextActive ? '开启自制应用防清退保护' : '暂停自制应用防清退保护',
                      async () => {
                        const next = await desktopApi().controlMiniappGuard(
                          nextActive ? 'start' : 'stop',
                        );
                        onSnapshotChange(next);
                        onNotice(
                          nextActive
                            ? '已写入 /userdata/.disable_app_whitelist_clean，自制应用受保护'
                            : '已移除豁免标记文件，原厂桌面联网白名单策略已恢复',
                        );
                      },
                    )
                  }
                />
              </div>
            </div>

            {guard.lastError && (
              <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                <span>最近一次对账异常：{guard.lastError}</span>
              </div>
            )}
          </div>
        ) : adbRootOnly && guard ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/40 px-3.5 py-3">
            <div className="flex flex-col gap-0.5">
              <Label
                htmlFor={`${idPrefix}-adb-guard-switch`}
                className="cursor-pointer text-xs font-semibold text-foreground"
              >
                阻止原厂桌面自动清退自制应用（原厂 ADB root 模式）
              </Label>
              <span className="text-[11px] text-muted-foreground">
                直接在可写 <code className="font-mono">/userdata</code> 分区创建或移除豁免标记文件，重启后依然保留
              </span>
            </div>
            <Switch
              id={`${idPrefix}-adb-guard-switch`}
              checked={guard.flagPresent}
              disabled={Boolean(busyLabel)}
              onCheckedChange={(nextActive) =>
                void onRunAction(
                  nextActive ? '开启防清退保护' : '关闭防清退保护',
                  async () => {
                    const next = await desktopApi().controlMiniappGuard(
                      nextActive ? 'enable' : 'stop',
                    );
                    onSnapshotChange(next);
                    onNotice(
                      nextActive
                        ? '已在 /userdata 写入防清退豁免标记'
                        : '已移除 /userdata 防清退豁免标记',
                    );
                  },
                )
              }
            />
          </div>
        ) : (
          <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
            连接词典笔后可实时查看与开关自制 miniapp 防清退保护服务
          </div>
        )}
      </CardContent>
    </Card>
  );
}
