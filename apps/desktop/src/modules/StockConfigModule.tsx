import {
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlock,
  Wifi,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AppSnapshot,
  CleanupTargetId,
  StockConfigSnapshot,
} from '../../shared/ipc.js';
import { desktopApi } from '../api.js';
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
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import { Switch } from '../components/ui/switch.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip.js';
import { maskSsid } from '../lib/privacy.js';
import { usePrivacy } from '../lib/privacyContext.js';
import { cn } from '../lib/utils.js';

export interface StockConfigModuleProps {
  snapshot: AppSnapshot;
  busyLabel: string | null;
  onRunAction: (label: string, fn: () => Promise<void>) => Promise<void>;
  onNotice: (msg: string) => void;
}

type ConfigTab = 'wifi' | 'parent' | 'cleanup';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function StockConfigModule({
  snapshot,
  busyLabel,
  onRunAction,
  onNotice,
}: StockConfigModuleProps) {
  const [activeTab, setActiveTab] = useState<ConfigTab>('wifi');
  const [data, setData] = useState<StockConfigSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [wifiPriority, setWifiPriority] = useState('5');
  const [confirmRemoveWifiIdx, setConfirmRemoveWifiIdx] = useState<number | null>(null);

  const [selectedCleanup, setSelectedCleanup] = useState<Set<CleanupTargetId>>(() => new Set());
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const { privacyMode } = usePrivacy();

  const deviceReady = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const connectedSerial = snapshot.connection.serial;

  const syncSnapshot = useCallback((next: StockConfigSnapshot) => {
    setData(next);
    setSelectedCleanup((prev) => {
      const nextSet = new Set<CleanupTargetId>();
      for (const t of next.cleanupTargets) {
        if (t.fileCount > 0 && (prev.size === 0 || prev.has(t.id))) {
          nextSet.add(t.id);
        }
      }
      return nextSet;
    });
  }, []);

  const loadData = useCallback(async () => {
    if (!deviceReady) {
      setData(null);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const next = await desktopApi().loadStockConfigSnapshot();
      syncSnapshot(next);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [deviceReady, syncSnapshot]);

  useEffect(() => {
    setConfirmRemoveWifiIdx(null);
    setConfirmCleanup(false);
    void loadData();
  }, [connectedSerial, deviceReady, loadData]);

  const totalReclaimableBytes = useMemo(
    () => (data?.cleanupTargets ?? []).reduce((sum, t) => sum + t.totalBytes, 0),
    [data],
  );

  const selectedCleanupBytes = useMemo(
    () =>
      (data?.cleanupTargets ?? [])
        .filter((t) => selectedCleanup.has(t.id))
        .reduce((sum, t) => sum + t.totalBytes, 0),
    [data, selectedCleanup],
  );

  const handleAddWifi = () => {
    const ssid = wifiSsid.trim();
    if (!ssid) return;
    const priorityNum = Number.parseInt(wifiPriority, 10);
    void onRunAction('写入 Wi-Fi 配置', async () => {
      const next = await desktopApi().addDeviceWifiNetwork({
        ssid,
        password: wifiPassword,
        priority: Number.isFinite(priorityNum) ? priorityNum : undefined,
      });
      syncSnapshot(next);
      setWifiSsid('');
      setWifiPassword('');
      onNotice(
        privacyMode
          ? '已写入 Wi-Fi 配置并尝试重新加载无线配置'
          : `已写入 Wi-Fi「${ssid}」并尝试重新加载无线配置`,
      );
    });
  };

  const handleRemoveWifi = (index: number, ssid: string) => {
    void onRunAction('删除 Wi-Fi', async () => {
      const next = await desktopApi().removeDeviceWifiNetwork(index);
      syncSnapshot(next);
      setConfirmRemoveWifiIdx(null);
      onNotice(
        privacyMode ? '已删除已保存的 Wi-Fi' : `已删除已保存的 Wi-Fi「${ssid}」`,
      );
    });
  };

  const handleToggleParentControl = (userId: string, sceneId: string, enabled: boolean) => {
    void onRunAction('更新家长管控开关', async () => {
      const next = await desktopApi().setParentControlScene(userId, sceneId, enabled);
      syncSnapshot(next);
      onNotice(`已${enabled ? '启用' : '关闭'}对应原厂功能场景`);
    });
  };

  const handleRunCleanup = () => {
    const ids = Array.from(selectedCleanup);
    if (ids.length === 0) return;
    void onRunAction('清理设备缓存', async () => {
      const { result, snapshot: next } = await desktopApi().runStorageCleanup(ids);
      syncSnapshot(next);
      setConfirmCleanup(false);
      onNotice(
        `已清理 ${result.removedFiles} 个文件，释放约 ${formatBytes(result.freedBytes)} 空间`,
      );
    });
  };

  const toggleCleanupItem = (id: CleanupTargetId, checked: boolean) => {
    setSelectedCleanup((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setConfirmCleanup(false);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">设备配置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            管理词典笔 Wi-Fi 网络、家长管控场景开关与可安全清理的日志缓存
          </p>
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={!deviceReady || loading || Boolean(busyLabel)}
              aria-label="刷新设备配置"
              onClick={() => void loadData()}
            >
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新</TooltipContent>
        </Tooltip>
      </div>

      {!deviceReady ? (
        <Card className="border-dashed bg-card/40">
          <CardContent className="flex h-60 flex-col items-center justify-center gap-2 py-8 text-center">
            <SlidersHorizontal className="size-8 text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground/85">未连接到词典笔</div>
            <p className="max-w-sm text-xs text-muted-foreground">
              连接词典笔后即可管理 Wi-Fi、家长管控与缓存清理。
            </p>
          </CardContent>
        </Card>
      ) : loadError ? (
        <Card className="border-red-500/30 bg-red-500/5">
          <CardContent className="flex h-48 flex-col items-center justify-center gap-3 py-6 text-center">
            <div className="text-sm font-medium text-red-700 dark:text-red-200">读取设备配置失败</div>
            <p className="max-w-md text-xs text-red-600/85 dark:text-red-300/80">{loadError}</p>
            <Button size="sm" variant="outline" onClick={() => void loadData()}>
              重试
            </Button>
          </CardContent>
        </Card>
      ) : loading && !data ? (
        <div className="flex h-56 flex-col items-center justify-center gap-2.5 text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          <span className="text-xs">正在读取原厂配置文件与缓存占用…</span>
        </div>
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as ConfigTab)}
          className="gap-4"
        >
          <TabsList>
            <TabsTrigger value="wifi">
              <Wifi className="size-3.5" />
              Wi-Fi 管理
              {data && (
                <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                  {data.wifiNetworks.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="parent">
              <Shield className="size-3.5" />
              家长管控
              {data && (
                <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                  {data.parentControls.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="cleanup">
              <Sparkles className="size-3.5" />
              空间清理
              {totalReclaimableBytes > 0 && (
                <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                  {formatBytes(totalReclaimableBytes)}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: Wi-Fi 管理 */}
          <TabsContent value="wifi" className="flex flex-col gap-4">
            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border/70 py-3.5">
                <div>
                  <CardTitle>添加或更新 Wi-Fi 网络</CardTitle>
                  <CardDescription>
                    写入 <code className="font-mono">/userdata/cfg/wpa_supplicant.conf</code> 并通过{' '}
                    <code className="font-mono">wpa_cli</code> 重新加载无线配置
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent className="pt-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.4fr_1.4fr_96px_auto] sm:items-end">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="wifi-ssid">Wi-Fi 名称（SSID）*</Label>
                    <Input
                      id="wifi-ssid"
                      value={wifiSsid}
                      onChange={(ev) => setWifiSsid(ev.target.value)}
                      placeholder="支持中英文 SSID"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="wifi-psk">密码（开放网络留空）</Label>
                    <Input
                      id="wifi-psk"
                      type="password"
                      value={wifiPassword}
                      onChange={(ev) => setWifiPassword(ev.target.value)}
                      placeholder="8~63 位 WPA/WPA2 密码"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="wifi-prio">优先级</Label>
                    <Input
                      id="wifi-prio"
                      type="number"
                      min={0}
                      max={99}
                      value={wifiPriority}
                      onChange={(ev) => setWifiPriority(ev.target.value)}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!wifiSsid.trim() || Boolean(busyLabel)}
                    onClick={handleAddWifi}
                  >
                    <Plus className="size-3.5" />
                    写入并应用
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border/70 py-3.5">
                <div>
                  <CardTitle>已保存的 Wi-Fi 列表（{data?.wifiNetworks.length ?? 0} 个）</CardTitle>
                  <CardDescription>密码已脱敏显示，同名 SSID 重新添加将覆盖更新</CardDescription>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {(data?.wifiNetworks.length ?? 0) === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    尚未保存任何 Wi-Fi 网络
                  </div>
                ) : (
                  <div className="divide-y divide-border/60">
                    {data!.wifiNetworks.map((net) => (
                      <div
                        key={`${net.index}-${net.ssid}`}
                        className="flex items-center justify-between gap-3 px-5 py-3 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {net.hasPassword ? (
                            <Lock className="size-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <Unlock className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                          )}
                          <span className="truncate font-medium text-foreground">
                            {maskSsid(net.ssid, privacyMode)}
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            {net.keyMgmt}
                          </Badge>
                          {net.priority != null && (
                            <span className="font-mono text-[10.5px] text-muted-foreground">
                              优先级 {net.priority}
                            </span>
                          )}
                        </div>

                        {confirmRemoveWifiIdx === net.index ? (
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="destructive"
                              className="h-6 px-2 text-[11px]"
                              disabled={Boolean(busyLabel)}
                              onClick={() => handleRemoveWifi(net.index, net.ssid)}
                            >
                              确认删除
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-1.5 text-[11px]"
                              onClick={() => setConfirmRemoveWifiIdx(null)}
                            >
                              取消
                            </Button>
                          </div>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                                disabled={Boolean(busyLabel)}
                                aria-label={`删除 Wi-Fi ${net.ssid}`}
                                onClick={() => setConfirmRemoveWifiIdx(net.index)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>删除网络</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Tab 2: 家长管控 */}
          <TabsContent value="parent" className="flex flex-col gap-3">
            <div className="text-xs text-muted-foreground">
              共 {data?.parentControls.length ?? 0} 个原厂功能管控场景（
              <code className="font-mono">/userdisk/database/parentcontrol.db</code>
              ），点击开关即时写入数据库：
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {(data?.parentControls ?? []).map((scene) => (
                <Card key={`${scene.userId}-${scene.sceneId}`} className="shadow-none">
                  <CardContent className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-foreground">
                        {scene.sceneName || scene.sceneId}
                      </div>
                      <div className="font-mono text-[10.5px] text-muted-foreground">
                        {scene.sceneId}
                        {scene.appId ? ` · ${scene.appId}` : ''}
                      </div>
                    </div>

                    <Switch
                      checked={scene.enabled}
                      disabled={Boolean(busyLabel)}
                      onCheckedChange={(checked) =>
                        handleToggleParentControl(scene.userId, scene.sceneId, checked)
                      }
                    />
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* Tab 4: 空间清理 */}
          <TabsContent value="cleanup" className="flex flex-col gap-3">
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div>
                  <div className="text-xs font-semibold text-foreground">
                    已选可释放约 {formatBytes(selectedCleanupBytes)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    仅清空选定缓存/日志目录内部文件，严格保留目录本身与全部用户数据库
                  </div>
                </div>

                {confirmCleanup ? (
                  <div className="flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1 dark:bg-red-950/60">
                    <span className="text-xs text-red-700 dark:text-red-200">
                      确认清理已选 {selectedCleanup.size} 项？
                    </span>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-7 px-2.5 text-xs"
                      disabled={Boolean(busyLabel)}
                      onClick={handleRunCleanup}
                    >
                      确认清理
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => setConfirmCleanup(false)}
                    >
                      取消
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={
                      selectedCleanup.size === 0 ||
                      selectedCleanupBytes === 0 ||
                      Boolean(busyLabel)
                    }
                    onClick={() => setConfirmCleanup(true)}
                  >
                    <Trash2 className="size-3.5" />
                    一键清理
                  </Button>
                )}
              </CardContent>
            </Card>

            <Card className="overflow-hidden">
              <CardContent className="divide-y divide-border/60 p-0">
                {(data?.cleanupTargets ?? []).map((target) => {
                  const checked = selectedCleanup.has(target.id);
                  const empty = target.fileCount === 0;
                  return (
                    <div
                      key={target.id}
                      onClick={() => {
                        if (!empty) toggleCleanupItem(target.id, !checked);
                      }}
                      className={cn(
                        'flex items-center justify-between gap-3 px-5 py-3 text-xs transition-colors',
                        empty ? 'opacity-55' : 'cursor-pointer hover:bg-muted/50',
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Checkbox
                          checked={checked && !empty}
                          disabled={empty}
                          onClick={(ev) => ev.stopPropagation()}
                          onCheckedChange={(v) => toggleCleanupItem(target.id, Boolean(v))}
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-foreground">{target.label}</div>
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            {target.description}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        <div className="font-mono text-xs font-medium text-foreground">
                          {formatBytes(target.totalBytes)}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground">
                          {target.fileCount} 个文件
                        </div>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
