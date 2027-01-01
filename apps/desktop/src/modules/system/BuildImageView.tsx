import { Disc } from 'lucide-react';
import { useState } from 'react';
import type { BackupSummary, DerivedImageManifest } from '../../../shared/ipc.js';
import { desktopApi } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import type { SystemActionProps } from './types.js';
import { ViewFooter } from './viewParts.js';

export function BuildImageView({
  golden,
  busyLabel,
  hasControl,
  onRunJob,
  onRefresh,
  onBuilt,
}: Pick<SystemActionProps, 'busyLabel' | 'hasControl' | 'onRunJob' | 'onRefresh'> & {
  golden: BackupSummary;
  onBuilt: (image: DerivedImageManifest) => void;
}) {
  const [label, setLabel] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const mismatch = Boolean(password && confirm && password !== confirm);

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="img-label">镜像名称（可选）</Label>
          <Input
            id="img-label"
            placeholder="例如：主力配置"
            value={label}
            disabled={Boolean(busyLabel)}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="img-root-pw">root 密码</Label>
            <Input
              id="img-root-pw"
              type="password"
              value={password}
              disabled={Boolean(busyLabel)}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="img-root-pw2">再次输入</Label>
            <Input
              id="img-root-pw2"
              type="password"
              value={confirm}
              aria-invalid={mismatch}
              disabled={Boolean(busyLabel)}
              onChange={(e) => setConfirm(e.target.value)}
              className={mismatch ? 'border-red-500/60' : undefined}
            />
          </div>
        </div>
        {mismatch && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            两次输入的密码不一致。
          </p>
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          请记住这个密码。镜像会信任这台电脑的 ADB 公钥；换电脑或 ADB 不可用时，要靠它通过 SSH
          登录词典笔。
        </p>
      </div>

      <ViewFooter
        hint={
          hasControl
            ? '制作时会借用词典笔打包，不会改动它的系统。'
            : '需要用 USB 连接词典笔才能制作镜像。'
        }
      >
        <Button
          type="button"
          disabled={Boolean(busyLabel) || !hasControl || !password || password !== confirm}
          onClick={() =>
            void onRunJob('derive', '制作镜像', async () => {
              const image = await desktopApi().buildDerivedImage({
                goldenBackupDir: golden.backupDir,
                rootPassword: password,
                label: label.trim() || undefined,
              });
              await onRefresh();
              onBuilt(image);
              return '镜像已保存到本地，并已选为待刷写镜像。';
            })
          }
        >
          <Disc />
          制作镜像
        </Button>
      </ViewFooter>
    </>
  );
}
