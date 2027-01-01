import { Check, Copy, KeyRound, Plus, RefreshCw, Terminal, TerminalSquare, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  SERVICE_SSH,
  type LocalSshPublicKey,
  type SshAuthorizedKeyEntry,
} from '../../../shared/ipc.js';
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
import {
  maskFingerprint,
  maskIp,
  maskSshCommand,
  maskSshComment,
  maskSshKeyPreview,
} from '../../lib/privacy.js';
import { usePrivacy } from '../../lib/privacyContext.js';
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
  const [copiedSsh, setCopiedSsh] = useState<boolean>(false);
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
    const locals = await desktopApi().listLocalSshPublicKeys().catch(() => []);
    setLocalKeys(locals);
    if (hasControl) {
      const remote = await desktopApi().listDeviceSshKeys().catch(() => []);
      setDeviceKeys(remote);
    } else {
      setDeviceKeys([]);
    }
  }, [hasControl]);

  useEffect(() => {
    void loadSshKeys();
    // 切换设备，或在上方无线配对写入隧道公钥后，重新读取设备上的公钥。
  }, [loadSshKeys, snapshot.connection.serial, access?.authorizedKeysCount]);

  const authorizedKeyIds = new Set(deviceKeys.map((k) => k.keyId));

  return (
    <Card>
      <CardHeader className="border-b border-border/70 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-emerald-600 dark:text-emerald-400">
            <TerminalSquare className="size-4" />
          </div>
          <div>
            <CardTitle>SSH 登录</CardTitle>
            <CardDescription>
              哪些电脑可以免密登录词典笔，以及用来确认设备身份的主机指纹
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-4 pt-4">
        {access ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/40 p-3.5">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted-foreground">Wi-Fi SSH 地址</span>
                {primarySshCmd ? (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(primarySshCmd);
                      setCopiedSsh(true);
                      onNotice(
                        privacyMode
                          ? '已复制 SSH 命令'
                          : `已复制 SSH 命令：${primarySshCmd}`,
                      );
                      window.setTimeout(() => setCopiedSsh(false), 1800);
                    }}
                    className="inline-flex w-fit cursor-pointer items-center gap-1.5 font-mono text-xs text-foreground transition-colors hover:text-sky-600 dark:hover:text-sky-300"
                  >
                    <span>{maskSshCommand(primarySshCmd, privacyMode)}</span>
                    {copiedSsh ? (
                      <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-3 text-muted-foreground" />
                    )}
                  </button>
                ) : (
                  <span className="font-mono text-xs text-muted-foreground">
                    未连接 Wi-Fi
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted-foreground">
                  Ed25519 主机指纹
                </span>
                <span className="max-w-xs truncate font-mono text-xs text-foreground/85">
                  {access.hostKeyFingerprint
                    ? maskFingerprint(
                        access.hostKeyFingerprint,
                        privacyMode,
                      )
                    : '—'}
                </span>
              </div>
            </div>

            {primaryIp && sshRunning && (
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  void onRunAction('打开 SSH 终端', async () => {
                    await desktopApi().openSshTerminal(primaryIp, sshPort);
                  })
                }
              >
                <Terminal />
                打开本机终端连接 ({maskIp(primaryIp, privacyMode)})
              </Button>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-border/80 bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
            {hasControl
              ? '当前处于 ADB root 维护模式（ydopen-agent 尚未运行）；您仍可在下方预先注入免密公钥，刷入硬化系统开机后立即生效。'
              : '连接词典笔后即可管理 SSH 登录公钥。'}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* 左列：本机公钥扫描 */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <KeyRound className="size-3.5 text-muted-foreground" />
                本机 SSH 公钥 (~/.ssh/*.pub)
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={Boolean(busyLabel)}
                onClick={() => void loadSshKeys()}
              >
                <RefreshCw />
                重新扫描
              </Button>
            </div>

            {localKeys.length === 0 ? (
              <div className="py-4 text-center text-xs text-muted-foreground">
                未在本机 <code className="font-mono">~/.ssh/</code> 下找到{' '}
                <code className="font-mono">*.pub</code>，可在右侧手动粘贴。
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {localKeys.map((lk) => {
                  const alreadyAdded = authorizedKeyIds.has(lk.keyId);
                  return (
                    <div
                      key={lk.keyId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="secondary" className="font-mono">
                            {lk.fileName}
                          </Badge>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {lk.keyType}
                          </span>
                        </div>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {maskSshKeyPreview(lk.keyPreview, privacyMode)}
                          {lk.comment
                            ? ` · ${maskSshComment(lk.comment, privacyMode)}`
                            : ''}
                        </span>
                      </div>

                      {alreadyAdded ? (
                        <Badge variant="success">已授权</Badge>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          disabled={Boolean(busyLabel) || !hasControl}
                          onClick={() =>
                            void onRunAction(
                              `注入公钥 ${lk.fileName}`,
                              async () => {
                                const updated =
                                  await desktopApi().addDeviceSshKey(
                                    lk.publicKey,
                                  );
                                setDeviceKeys(updated);
                                const nextSnap =
                                  await desktopApi().getSnapshot();
                                onSnapshotChange(nextSnap);
                                onNotice(
                                  `已将本机 ${lk.fileName} 免密公钥注入词典笔！`,
                                );
                              },
                            )
                          }
                        >
                          <Plus />
                          注入免密
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 右列：词典笔已授权公钥 + 手动粘贴 */}
          <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/80 bg-muted/35 p-3.5">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  词典笔已授权公钥 (authorized_keys)
                </span>
                <Badge variant="outline" className="font-mono">
                  {deviceKeys.length} 把
                </Badge>
              </div>

              {!hasControl ? (
                <div className="py-3 text-xs text-muted-foreground">
                  连接词典笔后显示已写入设备的公钥清单。
                </div>
              ) : deviceKeys.length === 0 ? (
                <div className="py-3 text-xs text-muted-foreground">
                  当前未配置免密公钥（SSH 登录走系统 root 密码）。
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {deviceKeys.map((dk) => (
                    <div
                      key={dk.keyId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono text-xs text-foreground">
                            {dk.comment
                              ? maskSshComment(dk.comment, privacyMode)
                              : dk.keyType}
                          </span>
                          {dk.tunnelOnly && (
                            <Badge variant="info" className="h-4 px-1.5 text-[10px]">
                              无线隧道专用
                            </Badge>
                          )}
                        </div>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {dk.keyType} ·{' '}
                          {maskSshKeyPreview(dk.keyPreview, privacyMode)}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={Boolean(busyLabel)}
                        className="text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300"
                        onClick={() =>
                          void onRunAction('移除 SSH 公钥', async () => {
                            const updated =
                              await desktopApi().removeDeviceSshKey(dk.keyId);
                            setDeviceKeys(updated);
                            const nextSnap = await desktopApi().getSnapshot();
                            onSnapshotChange(nextSnap);
                            onNotice('已从词典笔移除该公钥');
                          })
                        }
                      >
                        <Trash2 />
                        移除
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 border-t border-border/70 pt-2.5">
              <Input
                className="h-7 flex-1 font-mono text-[11.5px]"
                placeholder="粘贴单行公钥（ssh-ed25519 AAAA...）"
                value={customKeyInput}
                disabled={Boolean(busyLabel) || !hasControl}
                onChange={(e) => setCustomKeyInput(e.target.value)}
              />
              <Button
                type="button"
                variant="secondary"
                size="xs"
                className="h-7"
                disabled={
                  Boolean(busyLabel) || !hasControl || !customKeyInput.trim()
                }
                onClick={() =>
                  void onRunAction('添加 SSH 公钥', async () => {
                    const updated =
                      await desktopApi().addDeviceSshKey(customKeyInput);
                    setDeviceKeys(updated);
                    setCustomKeyInput('');
                    const nextSnap = await desktopApi().getSnapshot();
                    onSnapshotChange(nextSnap);
                    onNotice('已添加 SSH 免密登录公钥');
                  })
                }
              >
                <Plus />
                添加
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
