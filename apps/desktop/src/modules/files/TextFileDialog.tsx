import { Check, Copy, Lock, RotateCcw, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DeviceFileEntry, DeviceTextFileContent } from '../../../shared/ipc.js';
import { formatBytes } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.js';
import { CodeEditor } from './CodeEditor.js';

const MAX_INLINE_TEXT_BYTES = 512 * 1024;

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'jsonc',
  'conf',
  'cfg',
  'ini',
  'yaml',
  'yml',
  'toml',
  'xml',
  'csv',
  'tsv',
  'log',
  'sh',
  'bash',
  'zsh',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'css',
  'html',
  'htm',
  'py',
  'rs',
  'c',
  'h',
  'cpp',
  'hpp',
  'sql',
  'env',
  'pub',
  'list',
  'rc',
  'properties',
  'service',
  'rules',
]);

const TEXT_BASENAMES = new Set([
  'authorized_keys',
  'hosts',
  'hostname',
  'fstab',
  'passwd',
  'group',
  'profile',
  'version',
  'os-release',
  'ydopen-release',
  'cmdline',
  'resolv.conf',
  'wpa_supplicant.conf',
  'sshd_config',
  'readme',
  'license',
]);

/** 判断目录条目是否适合直接在桌面端以纯文本打开查看或编辑 */
export function isTextViewableFile(entry: DeviceFileEntry): boolean {
  if (entry.kind !== 'file') return false;
  if (entry.sizeBytes > MAX_INLINE_TEXT_BYTES) return false;
  const lower = entry.name.toLowerCase();
  if (TEXT_BASENAMES.has(lower)) return true;
  const dot = lower.lastIndexOf('.');
  if (dot <= 0 || dot === lower.length - 1) return false;
  return TEXT_EXTENSIONS.has(lower.slice(dot + 1));
}

/** 词典笔文本文件查看与编辑弹层（支持只读预览、编辑保存、⌘S 快捷键与复制） */
export function TextFileDialog({
  file,
  busy,
  onClose,
  onSave,
  onNotice,
}: {
  file: DeviceTextFileContent | null;
  busy: boolean;
  onClose: () => void;
  onSave: (nextContent: string) => Promise<void>;
  onNotice: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    setDraft(file?.content ?? '');
    setCopied(false);
  }, [file]);

  const dirty = Boolean(file && draft !== file.content);
  const canSave = Boolean(file?.writable && dirty && !busy);
  const lineCount = draft ? draft.split('\n').length : 0;
  const draftBytes = new TextEncoder().encode(draft).byteLength;
  const lastSlash = file ? file.path.lastIndexOf('/') : -1;
  const dirPrefix = file && lastSlash >= 0 ? file.path.slice(0, lastSlash + 1) : '';
  const fileName = file && lastSlash >= 0 ? file.path.slice(lastSlash + 1) : (file?.path ?? '');

  function handleCopy() {
    void navigator.clipboard.writeText(draft);
    setCopied(true);
    onNotice('已复制全文到剪贴板');
    window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <Dialog open={Boolean(file)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[76vh] max-w-3xl flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-5 py-3.5 pr-12">
          <DialogTitle className="min-w-0 truncate font-mono text-[13px] font-medium">
            <span className="text-muted-foreground">{dirPrefix}</span>
            <span className="text-foreground">{fileName}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {file?.writable ? '在线查看或编辑词典笔文本文件' : '只读预览词典笔文本文件'}
          </DialogDescription>
          {file && !file.writable && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-[10.5px] text-muted-foreground">
              <Lock className="size-2.5" />
              只读
            </span>
          )}
          {file?.writable && dirty && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/[0.08] px-2 py-0.5 text-[10.5px] text-amber-700 dark:text-amber-400">
              <span className="size-1.5 rounded-full bg-amber-500" />
              未保存
            </span>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col p-4">
          {file && (
            <CodeEditor
              filePath={file.path}
              value={draft}
              readOnly={!file.writable || busy}
              onChange={setDraft}
              onSaveShortcut={() => {
                if (canSave) void onSave(draft);
              }}
            />
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-5 py-3">
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            UTF-8 · {lineCount} 行 · {formatBytes(draftBytes)} · ⌘F 查找
            {file?.writable ? ' · ⌘S 保存' : ''}
          </span>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
              {copied ? (
                <Check className="text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Copy />
              )}
              {copied ? '已复制' : '复制全文'}
            </Button>

            {file?.writable && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!dirty || busy}
                  onClick={() => setDraft(file.content)}
                >
                  <RotateCcw />
                  还原
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!canSave}
                  onClick={() => void onSave(draft)}
                >
                  <Save />
                  保存回词典笔
                </Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
