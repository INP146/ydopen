import type { AppSnapshot } from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
import { usePrivacy } from '../lib/privacyContext.js';
import type { ToolboxModuleKey } from '../navigation.js';
import { DeviceCard } from './overview/DeviceCard.js';
import { NoticeBanner } from './overview/NoticeBanner.js';
import type { OverviewNotice } from './overview/notice.js';
import { PanelGrid } from './overview/PanelGrid.js';
import { overviewPanels } from './overview/panels.js';
import { WirelessDevicesCard } from './overview/WirelessDevicesCard.js';

export interface OverviewModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  notice: OverviewNotice | null;
  onDismissStandbySyncPrompt: () => void;
  onHotUpdateAgent: () => void;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSnapshotChange: (next: AppSnapshot) => void;
  onNotice: (msg: string) => void;
  onNavigate: (moduleKey: ToolboxModuleKey) => void;
}

/** 设备概览：最多一条提示、设备与快捷操作、各模块现状。这里信息求全，管理操作在对应模块里做。 */
export function OverviewModule({
  snapshot,
  busyLabel,
  notice,
  onDismissStandbySyncPrompt,
  onHotUpdateAgent,
  onRunAction,
  onRefresh,
  onSnapshotChange,
  onNotice,
  onNavigate,
}: OverviewModuleProps) {
  const { privacyMode } = usePrivacy();
  const { mode } = snapshot.connection;
  const actions = { snapshot, busyLabel, onRunAction, onSnapshotChange, onNotice };
  const canGoWireless =
    (mode === 'disconnected' || mode === 'no-adb') &&
    (snapshot.config.wirelessDevices ?? []).length > 0;

  return (
    <div className="flex flex-col gap-3.5">
      {notice && (
        <NoticeBanner
          {...actions}
          notice={notice}
          onRefresh={onRefresh}
          onNavigate={onNavigate}
          onHotUpdateAgent={onHotUpdateAgent}
          onDismissStandbySync={onDismissStandbySyncPrompt}
        />
      )}
      {canGoWireless && <WirelessDevicesCard {...actions} />}
      <DeviceCard {...actions} />
      <PanelGrid
        panels={overviewPanels(snapshot, privacyMode)}
        deviceSerial={snapshot.connection.serial}
        busy={Boolean(busyLabel)}
        onNavigate={onNavigate}
        onNotice={onNotice}
        onLaunchApp={(appId, name) =>
          void onRunAction(`启动 ${name}`, async () => {
            onSnapshotChange(await desktopApi().launchApp(appId));
            onNotice(`已在词典笔亮屏启动「${name}」`);
          })
        }
      />
    </div>
  );
}
