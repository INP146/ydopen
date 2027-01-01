import { Wifi } from 'lucide-react';
import { useState } from 'react';
import type { AppSnapshot } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Input } from '../../components/ui/input.js';
import { maskIp, maskSerial } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';

/** 没插数据线时的无线连接入口；配对记录在「连接与授权」管理 */
export function WirelessDevicesCard({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
}) {
  const [ipInputs, setIpInputs] = useState<Record<string, string>>({});
  const { privacyMode } = usePrivacy();

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border/70 px-5 py-2.5 text-xs">
        <span className="text-[13px] font-semibold text-foreground">无线连接</span>
        <span className="text-muted-foreground">
          词典笔和电脑在同一局域网时，已配对的设备不插线也能使用
        </span>
      </div>
      <div className="divide-y divide-border/70">
        {(snapshot.config.wirelessDevices ?? []).map((dev) => {
          const discovered =
            (snapshot.discoveredWirelessDevices ?? []).find((d) => d.pairedDeviceId === dev.id) ??
            null;
          const preferredIp = discovered?.ip ?? dev.lastIps[0] ?? '';
          const port = discovered?.sshPort ?? dev.port;
          const typedIp = ipInputs[dev.id];
          const ip = typedIp ?? preferredIp;
          return (
            <div key={dev.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-2.5">
              <div className="flex min-w-48 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="font-medium text-foreground">{dev.label}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {maskSerial(dev.id, privacyMode)}
                </span>
                {discovered ? (
                  <Badge variant="success">已在局域网发现</Badge>
                ) : (
                  <span className="text-muted-foreground">
                    {dev.lastIps.length > 0 ? '未发现，将使用上次的 IP' : '请填写词典笔的 Wi-Fi IP'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  value={privacyMode && !typedIp && ip ? maskIp(ip, true) : ip}
                  placeholder="例如 192.168.1.100"
                  aria-label={`${dev.label} 局域网 IP`}
                  className="h-7 w-40 font-mono text-xs"
                  onChange={(ev) =>
                    setIpInputs((prev) => ({ ...prev, [dev.id]: ev.target.value }))
                  }
                />
                <span className="font-mono text-[11px] text-muted-foreground">端口 {port}</span>
                <Button
                  type="button"
                  size="xs"
                  disabled={Boolean(busyLabel) || !ip.trim()}
                  onClick={() =>
                    void onRunAction('建立无线 SSH 隧道', async () => {
                      const targetIp = ip.trim();
                      onSnapshotChange(
                        await desktopApi().connectWirelessDevice(dev.id, targetIp, port),
                      );
                      onNotice(
                        privacyMode ? '已无线连接词典笔' : `已无线连接词典笔（${targetIp}）`,
                      );
                    })
                  }
                >
                  <Wifi className="size-3" />
                  连接
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
