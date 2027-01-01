import { Trash2, Wifi } from 'lucide-react';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';
import { maskFingerprint, maskIp, maskSerial } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { cn } from '../../lib/utils.js';
import type { AccessModuleProps } from './types.js';

export function WirelessPairingCard({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: AccessModuleProps) {
  const { privacyMode } = usePrivacy();
  const devices = snapshot.config.wirelessDevices ?? [];
  const isWireless = snapshot.connection.transport === 'wireless';
  const currentSerial = snapshot.connection.serial;
  const currentPaired = devices.some((dev) => dev.id === currentSerial);
  const canPair = snapshot.agent.reachable && !isWireless;

  const statusHint = isWireless
    ? '当前为无线连接；配对或刷新配对需要插上 USB 数据线。'
    : !snapshot.agent.reachable
      ? '用 USB 连接已硬化的词典笔（ydopen-agent 在线）后即可配对。'
      : currentPaired
        ? '当前 USB 设备已配对；若设备主机密钥变化，可点击「刷新配对」。'
        : '当前 USB 设备尚未与本机配对，配对后拔线可在同一局域网无线连接。';

  return (
    <Card className="overflow-hidden">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-semibold tracking-tight text-foreground">无线配对</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
            <span
              className={cn(
                'size-1.5 rounded-full',
                devices.length > 0 ? 'bg-sky-500' : 'bg-zinc-400 dark:bg-zinc-500',
              )}
            />
            {devices.length > 0 ? `${devices.length} 台已配对` : '未配对'}
          </span>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={Boolean(busyLabel) || !canPair}
          onClick={() =>
            void onRunAction('配对无线 SSH 隧道', async () => {
              const res = await desktopApi().pairWirelessDevice();
              onSnapshotChange(res.snapshot);
              onNotice('无线配对完成，拔掉数据线后可在「设备概览」无线连接');
            })
          }
        >
          <Wifi className="size-3.5" />
          {currentPaired ? '刷新配对' : '配对当前设备'}
        </Button>
      </div>

      {/* 已配对设备列表 */}
      {devices.length === 0 ? (
        <div className="flex h-20 items-center justify-center px-5 text-center text-xs text-muted-foreground">
          {statusHint}
        </div>
      ) : (
        <div className="divide-y divide-border/70">
          {devices.map((dev) => (
            <div
              key={dev.id}
              className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-muted/20"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-foreground">{dev.label}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {maskSerial(dev.id, privacyMode)}
                  </span>
                  {dev.id === currentSerial && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[10.5px] font-medium text-foreground/90">
                      <span className="size-1.5 rounded-full bg-emerald-500" />
                      当前设备
                    </span>
                  )}
                </div>
                <span className="truncate font-mono text-[11px] text-muted-foreground/85">
                  主机指纹{' '}
                  {dev.hostKeyFingerprint
                    ? maskFingerprint(dev.hostKeyFingerprint, privacyMode)
                    : '—'}
                </span>
                <span className="truncate text-[11px] text-muted-foreground">
                  上次 IP {dev.lastIps[0] ? maskIp(dev.lastIps[0], privacyMode) : '—'} · 配对于{' '}
                  {new Date(dev.pairedAt).toLocaleString()}
                  {dev.lastConnectedAt
                    ? ` · 上次无线连接 ${new Date(dev.lastConnectedAt).toLocaleString()}`
                    : ''}
                </span>
              </div>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={Boolean(busyLabel)}
                    className="shrink-0 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                    aria-label={`移除 ${dev.label} 的无线配对`}
                    onClick={() =>
                      void onRunAction('移除无线配对', async () => {
                        const next = await desktopApi().removeWirelessDevice(dev.id);
                        onSnapshotChange(next);
                        onNotice('已移除本机保存的配对记录');
                      })
                    }
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>移除本机配对记录</TooltipContent>
              </Tooltip>
            </div>
          ))}
        </div>
      )}

      {/* 底部说明栏 */}
      <div className="border-t border-border/70 bg-muted/20 px-5 py-2.5 text-[11px] text-muted-foreground">
        {devices.length > 0
          ? `${statusHint} 移除仅删除本机配对记录，如需撤销设备信任请在下方移除「无线隧道专用」公钥。`
          : '配对后拔掉数据线，即可在同一局域网内从「设备概览」直接建立无线连接。'}
      </div>
    </Card>
  );
}
