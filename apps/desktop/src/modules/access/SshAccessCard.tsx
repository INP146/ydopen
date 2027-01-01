import { Check, Copy, Plus, RefreshCw, Terminal, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  SERVICE_SSH,
  type LocalSshPublicKey,
  type SshAuthorizedKeyEntry,
} from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Input } from '../../components/ui/input.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';
import {
  maskFingerprint,
  maskIp,
  maskSshCommand,
  maskSshComment,
  maskSshKeyPreview,
} from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
import { cn } from '../../lib/utils.js';
import { findService } from '../services/serviceModel.js';
import type { AccessModuleProps } from './types.js';

export function SshAccessCard({
  snapshot,
  busyLabel,
  onRunAction,
  onSnapshotChange,
  onNotice,
}: AccessModuleProps) {
  const [localKeys, setLocalKeys] = useState<LocalSshPublicKey[]>([]);
  const [deviceKeys, setDeviceKeys] = useState<SshAuthorizedKeyEntry[]>([]);
  const [customKeyInput, setCustomKeyInput] = useState<string>('');
  const [copiedTarget, setCopiedTarget] = useState<'ssh' | 'fingerprint' | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { privacyMode } = usePrivacy();

  const access = snapshot.agent.access?.ssh ?? null;
  const sshRunning = findService(snapshot, SERVICE_SSH)?.state === 'running';
  const hasControl = Boolean(snapshot.agent.reachable || snapshot.root.authenticated);
  const wifiIps = access?.wifiIps ?? [];
  const primaryIp = wifiIps[0] ?? null;
  const sshPort = access?.port ?? 22;
  const primarySshCmd = primaryIp
    ? sshPort === 22
      ? `ssh root@${primaryIp}`
      : `ssh -p ${sshPort} root@${primaryIp}`
    : null;

  const loadSshKeys = useCallback(async () => {
    setRefreshing(true);
    try {
      const locals = await desktopApi().listLocalSshPublicKeys().catch(() => []);
      setLocalKeys(locals);
      if (hasControl) {
        const remote = await desktopApi().listDeviceSshKeys().catch(() => []);
        setDeviceKeys(remote);
      } else {
        setDeviceKeys([]);
      }
    } finally {
      setRefreshing(false);
    }
  }, [hasControl]);

  useEffect(() => {
    void loadSshKeys();
    // 切换设备，或在上方无线配对写入隧道公钥后，重新读取设备上的公钥。
  }, [loadSshKeys, snapshot.connection.serial, access?.authorizedKeysCount]);

  function copyWithFeedback(target: 'ssh' | 'fingerprint', value: string, toastLabel: string) {
    void navigator.clipboard.writeText(value);
    setCopiedTarget(target);
    onNotice(toastLabel);
    window.setTimeout(() => {
      setCopiedTarget((prev) => (prev === target ? null : prev));
    }, 1800);
  }

  const authorizedKeyIds = new Set(deviceKeys.map((k) => k.keyId));

  return (
    <Card className="overflow-hidden">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-semibold tracking-tight text-foreground">SSH 登录</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
            <span
              className={cn(
                'size-1.5 rounded-full',
                !hasControl
                  ? 'bg-zinc-400 dark:bg-zinc-500'
                  : deviceKeys.length > 0
                    ? 'bg-emerald-500'
                    : 'bg-zinc-400 dark:bg-zinc-500',
              )}
            />
            {hasControl ? `已授权 ${deviceKeys.length} 把` : '未连接'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {primaryIp && sshRunning && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void onRunAction('打开 SSH 终端', async () => {
                  await desktopApi().openSshTerminal(primaryIp, sshPort);
                })
              }
            >
              <Terminal className="size-3.5" />
              打开终端 ({maskIp(primaryIp, privacyMode)})
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={refreshing || Boolean(busyLabel)}
                onClick={() => void loadSshKeys()}
                aria-label="重新扫描 SSH 公钥"
              >
                <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>重新扫描本机与设备公钥</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* 连接地址与主机指纹条 */}
      {access ? (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 border-b border-border/70 bg-muted/20 px-5 py-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-[11px] text-muted-foreground">Wi-Fi 地址</span>
            {primarySshCmd ? (
              <button
                type="button"
                onClick={() =>
                  copyWithFeedback(
                    'ssh',
                    primarySshCmd,
                    privacyMode ? '已复制 SSH 命令' : `已复制 SSH 命令：${primarySshCmd}`,
                  )
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-xs text-foreground transition-colors hover:bg-muted"
              >
                <span>{maskSshCommand(primarySshCmd, privacyMode)}</span>
                {copiedTarget === 'ssh' ? (
                  <Check className="size-3 text-emerald-500" />
                ) : (
                  <Copy className="size-3 text-muted-foreground" />
                )}
              </button>
            ) : (
              <span className="font-mono text-xs text-muted-foreground">未连接 Wi-Fi</span>
            )}
          </div>

          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span className="shrink-0 text-[11px] text-muted-foreground">Ed25519 指纹</span>
            {access.hostKeyFingerprint ? (
              <button
                type="button"
                onClick={() =>
                  copyWithFeedback(
                    'fingerprint',
                    access.hostKeyFingerprint!,
                    '已复制主机指纹',
                  )
                }
                className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-xs text-foreground/90 transition-colors hover:bg-muted"
              >
                <span className="max-w-xs truncate">
                  {maskFingerprint(access.hostKeyFingerprint, privacyMode)}
                </span>
                {copiedTarget === 'fingerprint' ? (
                  <Check className="size-3 shrink-0 text-emerald-500" />
                ) : (
                  <Copy className="size-3 shrink-0 text-muted-foreground" />
                )}
              </button>
            ) : (
              <span className="font-mono text-xs text-muted-foreground">—</span>
            )}
          </div>
        </div>
      ) : (
        <div className="border-b border-border/70 bg-muted/20 px-5 py-2.5 text-xs text-muted-foreground">
          {hasControl
            ? '当前处于 ADB root 维护模式（ydopen-agent 尚未运行）；仍可在下方预先注入免密公钥，刷入硬化系统开机后生效。'
            : '连接词典笔后即可管理 SSH 免密登录公钥。'}
        </div>
      )}

      {/* 双栏公钥管理：左右独立子容器，内部扁平列表无套娃 */}
      <div className="grid grid-cols-1 gap-3.5 p-4 lg:grid-cols-2">
        {/* 左栏：本机公钥 */}
        <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-muted/15">
          <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
            <span>
              本机 SSH 公钥 (<code className="font-mono">~/.ssh/*.pub</code>)
            </span>
            <span className="font-mono tabular-nums">{localKeys.length}</span>
          </div>

          {localKeys.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-3.5 py-6 text-center text-xs text-muted-foreground">
              未在本机 <code className="mx-1 font-mono">~/.ssh/</code> 找到{' '}
              <code className="mx-1 font-mono">*.pub</code>，可在右侧手动粘贴。
            </div>
          ) : (
            <div className="divide-y divide-border/60">
              {localKeys.map((lk) => {
                const alreadyAdded = authorizedKeyIds.has(lk.keyId);
                return (
                  <div
                    key={lk.keyId}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/25"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-xs font-medium text-foreground">
                          {lk.fileName}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {lk.keyType}
                        </span>
                      </div>
                      <span className="truncate font-mono text-[11px] text-muted-foreground/85">
                        {maskSshKeyPreview(lk.keyPreview, privacyMode)}
                        {lk.comment ? ` · ${maskSshComment(lk.comment, privacyMode)}` : ''}
                      </span>
                    </div>

                    {alreadyAdded ? (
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
                        disabled={Boolean(busyLabel) || !hasControl}
                        onClick={() =>
                          void onRunAction(`注入公钥 ${lk.fileName}`, async () => {
                            const updated = await desktopApi().addDeviceSshKey(lk.publicKey);
                            setDeviceKeys(updated);
                            const nextSnap = await desktopApi().getSnapshot();
                            onSnapshotChange(nextSnap);
                            onNotice(`已将本机 ${lk.fileName} 免密公钥注入词典笔`);
                          })
                        }
                      >
                        <Plus className="size-3" />
                        注入免密
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 右栏：词典笔已授权公钥 + 手动粘贴 */}
        <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-muted/15">
          <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
            <span>
              词典笔已授权公钥 (<code className="font-mono">authorized_keys</code>)
            </span>
            <span className="font-mono tabular-nums">{deviceKeys.length}</span>
          </div>

          <div className="flex-1">
            {!hasControl ? (
              <div className="flex h-full items-center justify-center px-3.5 py-6 text-center text-xs text-muted-foreground">
                连接词典笔后显示已写入设备的公钥清单
              </div>
            ) : deviceKeys.length === 0 ? (
              <div className="flex h-full items-center justify-center px-3.5 py-6 text-center text-xs text-muted-foreground">
                当前未配置免密公钥（SSH 登录走系统 root 密码）
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {deviceKeys.map((dk) => (
                  <div
                    key={dk.keyId}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/25"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-mono text-xs font-medium text-foreground">
                          {dk.comment ? maskSshComment(dk.comment, privacyMode) : dk.keyType}
                        </span>
                        {dk.tunnelOnly && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[10.5px] font-medium text-foreground/90">
                            <span className="size-1.5 rounded-full bg-sky-500" />
                            无线隧道专用
                          </span>
                        )}
                      </div>
                      <span className="truncate font-mono text-[11px] text-muted-foreground/85">
                        {dk.keyType} · {maskSshKeyPreview(dk.keyPreview, privacyMode)}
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
                          aria-label="移除 SSH 公钥"
                          onClick={() =>
                            void onRunAction('移除 SSH 公钥', async () => {
                              const updated = await desktopApi().removeDeviceSshKey(dk.keyId);
                              setDeviceKeys(updated);
                              const nextSnap = await desktopApi().getSnapshot();
                              onSnapshotChange(nextSnap);
                              onNotice('已从词典笔移除该公钥');
                            })
                          }
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>移除公钥</TooltipContent>
                    </Tooltip>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 手动粘贴 */}
          <div className="flex items-center gap-1.5 border-t border-border/60 bg-muted/25 px-3.5 py-2.5">
            <Input
              className="h-7 flex-1 font-mono text-[11.5px]"
              placeholder="粘贴单行公钥（ssh-ed25519 AAAA...）"
              value={customKeyInput}
              disabled={Boolean(busyLabel) || !hasControl}
              onChange={(e) => setCustomKeyInput(e.target.value)}
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="h-7"
              disabled={Boolean(busyLabel) || !hasControl || !customKeyInput.trim()}
              onClick={() =>
                void onRunAction('添加 SSH 公钥', async () => {
                  const updated = await desktopApi().addDeviceSshKey(customKeyInput);
                  setDeviceKeys(updated);
                  setCustomKeyInput('');
                  const nextSnap = await desktopApi().getSnapshot();
                  onSnapshotChange(nextSnap);
                  onNotice('已添加 SSH 免密登录公钥');
                })
              }
            >
              <Plus className="size-3" />
              添加
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
