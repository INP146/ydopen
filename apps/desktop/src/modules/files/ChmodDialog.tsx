import { useEffect, useState } from 'react';
import type { DeviceFileEntry } from '../../../shared/ipc.js';
import { Button } from '../../components/ui/button.js';
import { Checkbox } from '../../components/ui/checkbox.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { cn } from '../../lib/utils.js';

const PRESETS: Array<{ mode: string; label: string }> = [
  { mode: '0644', label: '0644 · 常规文件' },
  { mode: '0755', label: '0755 · 可执行 / 目录' },
  { mode: '0600', label: '0600 · 仅所有者读写' },
  { mode: '0700', label: '0700 · 仅所有者可用' },
];

const ROWS = [
  { label: '所有者', shift: 6 },
  { label: '用户组', shift: 3 },
  { label: '其他用户', shift: 0 },
] as const;

const BITS = [
  { label: '读 (r)', mask: 4 },
  { label: '写 (w)', mask: 2 },
  { label: '执行 (x)', mask: 1 },
] as const;

function parseModeValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[0-7]{3,4}$/.test(trimmed)) return null;
  const val = Number.parseInt(trimmed, 8);
  return Number.isFinite(val) && val >= 0 && val <= 0o7777 ? val : null;
}

function formatOctal(mode: number): string {
  return (mode & 0o7777).toString(8).padStart(4, '0');
}

function formatSymbolic(mode: number): string {
  const tri = (shift: number) => {
    const v = (mode >> shift) & 7;
    return `${v & 4 ? 'r' : '-'}${v & 2 ? 'w' : '-'}${v & 1 ? 'x' : '-'}`;
  };
  return `${tri(6)}${tri(3)}${tri(0)}`;
}

/** 词典笔文件 / 目录 POSIX 权限修改弹层 */
export function ChmodDialog({
  entry,
  busy,
  onClose,
  onApply,
}: {
  entry: DeviceFileEntry | null;
  busy: boolean;
  onClose: () => void;
  onApply: (modeOctal: string, recursive: boolean) => Promise<void>;
}) {
  const [modeInput, setModeInput] = useState<string>('0644');
  const [recursive, setRecursive] = useState<boolean>(false);

  useEffect(() => {
    if (entry) {
      const parsed = parseModeValue(entry.modeOctal);
      setModeInput(parsed !== null ? formatOctal(parsed) : '0644');
      setRecursive(false);
    }
  }, [entry]);

  const isDir = entry?.kind === 'dir';
  const parsedMode = parseModeValue(modeInput);
  const initialMode = entry ? parseModeValue(entry.modeOctal) : null;
  const unchanged =
    !recursive && parsedMode !== null && initialMode !== null && parsedMode === initialMode;
  const canApply = Boolean(entry && parsedMode !== null && !unchanged && !busy);

  const lastSlash = entry ? entry.path.lastIndexOf('/') : -1;
  const dirPrefix = entry && lastSlash >= 0 ? entry.path.slice(0, lastSlash + 1) : '';
  const fileName = entry && lastSlash >= 0 ? entry.path.slice(lastSlash + 1) : (entry?.path ?? '');

  function toggleBit(shift: number, mask: number) {
    const base = parsedMode ?? 0o644;
    const bit = mask << shift;
    setModeInput(formatOctal(base ^ bit));
  }

  return (
    <Dialog open={Boolean(entry)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <div className="flex items-center gap-2 border-b border-border/70 px-5 py-3.5 pr-12">
          <DialogTitle className="min-w-0 truncate font-mono text-[13px] font-medium">
            <span className="text-muted-foreground">{dirPrefix}</span>
            <span className="text-foreground">{fileName}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            修改词典笔文件或目录的 POSIX 八进制权限
          </DialogDescription>
        </div>

        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            if (canApply && parsedMode !== null) {
              void onApply(formatOctal(parsedMode), isDir && recursive);
            }
          }}
        >
          <div className="flex flex-col gap-4 px-5 py-4">
            {/* 常用快捷预设 */}
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((preset) => {
                const active = parsedMode !== null && formatOctal(parsedMode) === preset.mode;
                return (
                  <button
                    key={preset.mode}
                    type="button"
                    disabled={busy}
                    onClick={() => setModeInput(preset.mode)}
                    className={cn(
                      'cursor-pointer rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors disabled:opacity-50',
                      active
                        ? 'border-border bg-muted font-medium text-foreground shadow-2xs'
                        : 'border-border/60 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* 3×3 权限勾选矩阵 */}
            <div className="overflow-hidden rounded-lg border border-border/75">
              <div className="grid grid-cols-[1fr_repeat(3,4.25rem)] items-center border-b border-border/60 bg-muted/35 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                <span>角色</span>
                {BITS.map((b) => (
                  <span key={b.label} className="text-center">
                    {b.label}
                  </span>
                ))}
              </div>
              <div className="divide-y divide-border/50">
                {ROWS.map((row) => (
                  <div
                    key={row.label}
                    className="grid grid-cols-[1fr_repeat(3,4.25rem)] items-center px-3 py-2 text-xs"
                  >
                    <span className="text-foreground/90">{row.label}</span>
                    {BITS.map((bit) => {
                      const checked =
                        parsedMode !== null && Boolean((parsedMode >> row.shift) & bit.mask);
                      return (
                        <div key={bit.label} className="flex justify-center">
                          <Checkbox
                            checked={checked}
                            disabled={busy}
                            aria-label={`${row.label} ${bit.label}`}
                            onCheckedChange={() => toggleBit(row.shift, bit.mask)}
                          />
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {/* 八进制输入与符号预览 */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Label htmlFor="chmod-octal" className="text-xs text-muted-foreground">
                  八进制值
                </Label>
                <Input
                  id="chmod-octal"
                  value={modeInput}
                  disabled={busy}
                  maxLength={4}
                  placeholder="0644"
                  onChange={(ev) => setModeInput(ev.target.value)}
                  className="h-7 w-24 font-mono text-xs tabular-nums"
                />
              </div>

              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {parsedMode !== null ? formatSymbolic(parsedMode) : '格式无效'}
              </span>
            </div>

            {isDir && (
              <label
                htmlFor="chmod-recursive"
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs text-foreground/90 select-none"
              >
                <Checkbox
                  id="chmod-recursive"
                  checked={recursive}
                  disabled={busy}
                  onCheckedChange={(checked) => setRecursive(Boolean(checked))}
                />
                <span>同时应用到全部子目录与文件（递归）</span>
              </label>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border/70 bg-muted/20 px-5 py-3">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={!canApply}>
              应用权限
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
