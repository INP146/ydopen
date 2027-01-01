import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AdbAuthorizedKeyEntry, LocalAdbPublicKey } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Input } from '../../components/ui/input.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';
import { maskSshComment, maskSshKeyPreview } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { cn } from '../../lib/utils.js';
import type { AccessModuleProps } from './types.js';

export function AdbAccessCard({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: AccessModuleProps) {
  const [localAdbKeys, setLocalAdbKeys] = useState<LocalAdbPublicKey[]>([]);
  const [deviceAdbKeys, setDeviceAdbKeys] = useState<AdbAuthorizedKeyEntry[]>([]);
  const [customAdbKeyInput, setCustomAdbKeyInput] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);
  const { privacyMode } = usePrivacy();

  const agentAccessReady = Boolean(snapshot.agent.access);

  const loadAdbKeys = useCallback(async () => {
    setRefreshing(true);
    try {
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
    } finally {
      setRefreshing(false);
    }
  }, [snapshot.agent.reachable]);

  useEffect(() => {
    void loadAdbKeys();
  }, [loadAdbKeys, snapshot.connection.serial]);

  const authorizedAdbBodies = new Set(
    deviceAdbKeys.map((k) => k.key.split(/\s+/)[0] ?? '').filter(Boolean),
  );

  return (
    <Card className="overflow-hidden">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-semibold tracking-tight text-foreground">USB ADB 授权</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
            <span
              className={cn(
                'size-1.5 rounded-full',
                !agentAccessReady
                  ? 'bg-zinc-400 dark:bg-zinc-500'
                  : deviceAdbKeys.length > 0
                    ? 'bg-emerald-500'
                    : 'bg-zinc-400 dark:bg-zinc-500',
              )}
            />
            {agentAccessReady ? `已授权 ${deviceAdbKeys.length} 把` : '需 Agent 在线'}
          </span>
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={refreshing || Boolean(busyLabel)}
              onClick={() => void loadAdbKeys()}
              aria-label="重新扫描 ADB 公钥"
            >
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>重新扫描本机与设备公钥</TooltipContent>
        </Tooltip>
      </div>

      {/* 主体：左右独立子容器，内部扁平列表无套娃 */}
      {agentAccessReady ? (
        <div className="grid grid-cols-1 gap-3.5 p-4 lg:grid-cols-2">
          {/* 左栏：本机 ADB 公钥 */}
          <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-muted/15">
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
              <span>本机 ADB 公钥（内置 + 外部终端）</span>
              <span className="font-mono tabular-nums">{localAdbKeys.length}</span>
            </div>

            {localAdbKeys.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-3.5 py-6 text-center text-xs text-muted-foreground">
                未检测到本机 <code className="mx-1 font-mono">adbkey.pub</code>（首次部署或热更新 Agent 时会自动生成）
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {localAdbKeys.map((lk) => {
                  const body = lk.key.split(/\s+/)[0] ?? '';
                  const injected = authorizedAdbBodies.has(body);
                  return (
                    <div
                      key={lk.filePath}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/25"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-mono text-xs font-medium text-foreground">
                            {lk.source === 'ydopen-home'
                              ? 'Ydopen 内置 adbkey.pub'
                              : '~/.android/adbkey.pub'}
                          </span>
                          <span className="inline-flex items-center rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground">
                            {lk.source === 'ydopen-home' ? '内置' : '外部终端'}
                          </span>
                        </div>
                        <span className="truncate font-mono text-[11px] text-muted-foreground/85">
                          {maskSshKeyPreview(lk.keyPreview, privacyMode)}
                          {lk.comment ? ` · ${maskSshComment(lk.comment, privacyMode)}` : ''}
                        </span>
                      </div>

                      {injected ? (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground/90">
                          <span className="size-1.5 rounded-full bg-emerald-500" />
                          已授权
                        </span>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="shrink-0"
                          disabled={Boolean(busyLabel)}
                          onClick={() =>
                            void onRunAction('授权 ADB 公钥', async () => {
                              const updated = await desktopApi().addDeviceAdbKey(lk.key);
                              setDeviceAdbKeys(updated.keys);
                              const nextSnap = await desktopApi().getSnapshot();
                              onSnapshotChange(nextSnap);
                              onNotice('已写入词典笔 ADB 授权公钥');
                            })
                          }
                        >
                          <Plus className="size-3" />
                          授权写入
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 右栏：词典笔已授权 ADB 公钥 + 手动粘贴 */}
          <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-muted/15">
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
              <span>
                词典笔已授权 ADB 公钥 (<code className="font-mono">adb_keys</code>)
              </span>
              <span className="font-mono tabular-nums">{deviceAdbKeys.length}</span>
            </div>

            <div className="flex-1">
              {deviceAdbKeys.length === 0 ? (
                <div className="flex h-full items-center justify-center px-3.5 py-6 text-center text-xs text-muted-foreground">
                  当前未写入 ADB 公钥（可从左侧一键授权或热更新 Agent 自动同步）
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {deviceAdbKeys.map((dk) => {
                    const body = dk.key.split(/\s+/)[0] ?? dk.key;
                    const preview =
                      body.length > 24 ? `${body.slice(0, 12)}…${body.slice(-10)}` : body;
                    const isReadOnly = dk.source === 'rootfs-fallback';
                    return (
                      <div
                        key={`${dk.source}-${body.slice(0, 24)}`}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/25"
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-mono text-xs font-medium text-foreground">
                              {dk.comment
                                ? maskSshComment(dk.comment, privacyMode)
                                : 'ADB RSA-2048 公钥'}
                            </span>
                            {isReadOnly && (
                              <span className="inline-flex items-center rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground">
                                只读保底
                              </span>
                            )}
                          </div>
                          <span className="truncate font-mono text-[11px] text-muted-foreground/85">
                            {maskSshKeyPreview(preview, privacyMode)}
                          </span>
                        </div>

                        {isReadOnly ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex shrink-0">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled
                                  aria-label="只读保底公钥不可移除"
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>只读根分区保底公钥，不可移除</TooltipContent>
                          </Tooltip>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                disabled={Boolean(busyLabel)}
                                className="shrink-0 text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                                aria-label="移除 ADB 公钥"
                                onClick={() =>
                                  void onRunAction('移除 ADB 公钥', async () => {
                                    const updated = await desktopApi().removeDeviceAdbKey(dk.key);
                                    setDeviceAdbKeys(updated.keys);
                                    const nextSnap = await desktopApi().getSnapshot();
                                    onSnapshotChange(nextSnap);
                                    onNotice('已从词典笔移除该 ADB 公钥');
                                  })
                                }
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>移除公钥</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 手动粘贴 */}
            <div className="flex items-center gap-1.5 border-t border-border/60 bg-muted/25 px-3.5 py-2.5">
              <Input
                className="h-7 flex-1 font-mono text-[11.5px]"
                placeholder="粘贴单行 adbkey.pub 公钥"
                value={customAdbKeyInput}
                disabled={Boolean(busyLabel)}
                onChange={(e) => setCustomAdbKeyInput(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-7"
                disabled={Boolean(busyLabel) || !customAdbKeyInput.trim()}
                onClick={() =>
                  void onRunAction('添加 ADB 公钥', async () => {
                    const updated = await desktopApi().addDeviceAdbKey(customAdbKeyInput);
                    setDeviceAdbKeys(updated.keys);
                    setCustomAdbKeyInput('');
                    const nextSnap = await desktopApi().getSnapshot();
                    onSnapshotChange(nextSnap);
                    onNotice('已添加 ADB 授权公钥');
                  })
                }
              >
                <Plus className="size-3" />
                添加
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex h-24 items-center justify-center px-5 text-center text-xs text-muted-foreground">
          连接已硬化词典笔（<code className="mx-1 font-mono">ydopen-agent</code> 在线）后可管理 ADB 授权公钥
        </div>
      )}

      {/* 底部说明栏 */}
      <div className="border-t border-border/70 bg-muted/20 px-5 py-2.5 text-[11px] text-muted-foreground">
        由 <code className="font-mono text-foreground/80">ydopen-adbd</code> 按 RSA-2048 公钥校验 USB 调试授权；保底公钥固化在只读根分区，异常恢复后仍可插线维护。
      </div>
    </Card>
  );
}
