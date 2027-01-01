import { KeyRound, Plus, RefreshCw, Trash2, Usb } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AdbAuthorizedKeyEntry, LocalAdbPublicKey } from '../../../shared/ipc.js';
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
import { Input } from '../../components/ui/input.js';
import { maskSshComment, maskSshKeyPreview } from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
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
  const { privacyMode } = usePrivacy();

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
    void loadAdbKeys();
  }, [loadAdbKeys, snapshot.connection.serial]);

  const authorizedAdbBodies = new Set(
    deviceAdbKeys.map((k) => k.key.split(/\s+/)[0] ?? '').filter(Boolean),
  );

  return (
    <Card>
      <CardHeader className="border-b border-border/70 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sky-600 dark:text-sky-400">
            <Usb className="size-4" />
          </div>
          <div>
            <CardTitle>USB ADB 授权</CardTitle>
            <CardDescription>
              哪些电脑插线后可以使用 <code className="font-mono">adb</code>，由{' '}
              <code className="font-mono">ydopen-adbd</code> 按 RSA-2048 公钥认证
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="pt-4">
        {snapshot.agent.reachable && snapshot.agent.usb ? (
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
        ) : (
          <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 px-4 text-xs text-muted-foreground">
            连接已硬化词典笔（<code className="mx-1 font-mono">ydopen-agent</code> 在线）后可管理 ADB 授权公钥
          </div>
        )}
      </CardContent>
    </Card>
  );
}
