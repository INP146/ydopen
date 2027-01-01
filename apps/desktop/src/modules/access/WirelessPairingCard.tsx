import { Trash2, Wifi } from 'lucide-react';
import { desktopApi } from '../../api.js';
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card.js';
import { maskFingerprint, maskIp, maskSerial } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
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

  return (
    <Card>
      <CardHeader className="border-b border-border/70 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
            <Wifi className="size-4" />
          </div>
          <div>
            <CardTitle>无线配对</CardTitle>
            <CardDescription>
              配对后拔掉数据线，可在同一局域网内从「设备概览」无线连接
            </CardDescription>
          </div>
        </div>
        <Badge variant={devices.length > 0 ? 'info' : 'secondary'}>
          {devices.length > 0 ? `${devices.length} 台已配对` : '未配对'}
        </Badge>
      </CardHeader>

      <CardContent className="flex flex-col gap-2.5 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/40 p-3.5">
          <span className="text-xs text-muted-foreground">
            {isWireless
              ? '当前为无线连接。配对和刷新配对需要插上 USB 数据线。'
              : !snapshot.agent.reachable
                ? '用 USB 连接已硬化的词典笔（ydopen-agent 在线）后即可配对。'
                : currentPaired
                  ? '当前 USB 设备已配对。设备的主机密钥变化后，需要刷新配对。'
                  : '当前 USB 设备尚未与本机配对。'}
          </span>
          <Button
            type="button"
            size="sm"
            variant={currentPaired ? 'outline' : 'default'}
            disabled={Boolean(busyLabel) || !canPair}
            onClick={() =>
              void onRunAction('配对无线 SSH 隧道', async () => {
                const res = await desktopApi().pairWirelessDevice();
                onSnapshotChange(res.snapshot);
                onNotice('无线配对完成，拔掉数据线后可在「设备概览」无线连接');
              })
            }
          >
            <Wifi />
            {currentPaired ? '刷新配对' : '配对当前设备'}
          </Button>
        </div>

        {devices.map((dev) => (
          <div
            key={dev.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/35 p-3"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-foreground">{dev.label}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {maskSerial(dev.id, privacyMode)}
                </span>
                {dev.id === currentSerial && (
                  <Badge variant="success" className="h-4 px-1.5 text-[10px]">
                    当前设备
                  </Badge>
                )}
              </div>
              <span className="truncate font-mono text-[11px] text-muted-foreground">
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
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={Boolean(busyLabel)}
              className="shrink-0 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
              onClick={() =>
                void onRunAction('移除无线配对', async () => {
                  const next = await desktopApi().removeWirelessDevice(dev.id);
                  onSnapshotChange(next);
                  onNotice('已移除本机保存的配对记录');
                })
              }
            >
              <Trash2 />
              移除
            </Button>
          </div>
        ))}

        {devices.length > 0 && (
          <p className="text-[11px] text-muted-foreground">
            移除只删除本机保存的配对记录。要让词典笔不再信任本机，还需在下方「SSH
            登录」中移除标有「无线隧道专用」的公钥。
          </p>
        )}
      </CardContent>
    </Card>
  );
}
