import { ChevronRight, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type {
  ServiceDefinition,
  ServiceRestartPolicy,
  ServiceSaveRequest,
  ServiceSummary,
} from '../../../shared/ipc.js';
import { Button } from '../../components/ui/button.js';
import { Checkbox } from '../../components/ui/checkbox.js';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select.js';
import { cn } from '../../lib/utils.js';
import {
  EMPTY_FORM,
  previewCommand,
  suggestId,
  toDefinition,
  toForm,
  usesShellSyntax,
  type ServiceForm,
} from './serviceForm.js';

/** `service` 为 null 表示新建；`definition` 为 null 而 `service` 存在表示原定义已损坏。 */
export interface EditorTarget {
  service: ServiceSummary | null;
  definition: ServiceDefinition | null;
}

export interface ServiceEditorDialogProps {
  target: EditorTarget;
  takenIds: string[];
  busy: boolean;
  onClose: () => void;
  /** 失败时抛出，错误显示在弹窗里。 */
  onSave: (id: string, request: ServiceSaveRequest, startNow: boolean) => Promise<void>;
}

const RESTART_LABELS: Record<ServiceRestartPolicy, string> = {
  never: '不重启',
  'on-failure': '出错时重启',
  always: '总是重启',
};

const TEXTAREA_CLASS =
  'w-full resize-y rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs leading-relaxed text-foreground shadow-2xs transition-colors outline-none placeholder:text-muted-foreground hover:border-ring/60 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40';

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      {children}
      {hint && <p className="text-[11px] leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function ServiceEditorDialog({
  target,
  takenIds,
  busy,
  onClose,
  onSave,
}: ServiceEditorDialogProps) {
  const { service, definition } = target;
  const isNew = service === null;
  const [form, setForm] = useState<ServiceForm>(() =>
    definition ? toForm(definition) : { ...EMPTY_FORM, name: service?.name ?? '' },
  );
  const [customId, setCustomId] = useState<string | null>(null);
  const [makeExecutable, setMakeExecutable] = useState(true);
  const [startNow, setStartNow] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const args = previewCommand(form.command);
  const id = service?.id ?? customId ?? suggestId(args, takenIds);
  // 执行位只能加在用户分区的文件上，系统自带的程序不需要。
  const canMakeExecutable = args[0]?.startsWith('/userdisk/') ?? false;
  const complete = Boolean(form.name.trim() && form.command.trim() && id);

  function update(patch: Partial<ServiceForm>) {
    setForm((prev) => ({ ...prev, ...patch }));
    setError(null);
  }

  async function submit() {
    setError(null);
    try {
      const request: ServiceSaveRequest = {
        definition: toDefinition(form),
        createOnly: isNew,
        makeExecutable: canMakeExecutable && makeExecutable,
      };
      await onSave(id, request, isNew && startNow);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[88vh] max-w-xl">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (complete && !busy) void submit();
          }}
        >
          <div className="flex flex-col gap-1 border-b border-border/70 px-5 py-3.5 pr-12">
            <DialogTitle className="text-[14px] font-semibold">
              {isNew ? '添加服务' : `编辑「${service.name}」`}
            </DialogTitle>
            <DialogDescription className="text-xs">
              服务以 root 身份运行，可以读写词典笔上的任何数据，只添加你信任的程序。
            </DialogDescription>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
            <Field
              id="service-command"
              label="命令"
              hint={
                usesShellSyntax(args) ? (
                  <span className="text-amber-700 dark:text-amber-300">
                    命令不经过 shell，管道和重定向不会生效。需要时写成{' '}
                    <code className="font-mono">/bin/sh -c '…'</code>。
                  </span>
                ) : (
                  '程序写绝对路径，后面接参数。程序要保持在前台运行，自己转入后台会被当作已退出。'
                )
              }
            >
              <textarea
                id="service-command"
                rows={2}
                spellCheck={false}
                className={TEXTAREA_CLASS}
                placeholder="/userdisk/apps/demo/demo --port 8080"
                value={form.command}
                onChange={(ev) => update({ command: ev.target.value })}
              />
            </Field>

            <div className="grid grid-cols-2 gap-4">
              <Field id="service-name" label="名称">
                <Input
                  id="service-name"
                  value={form.name}
                  onChange={(ev) => update({ name: ev.target.value })}
                />
              </Field>
              <Field
                id="service-id"
                label="标识"
                hint={isNew ? '小写字母、数字和连字符，创建后不能修改' : undefined}
              >
                <Input
                  id="service-id"
                  className="font-mono"
                  spellCheck={false}
                  disabled={!isNew}
                  value={id}
                  onChange={(ev) => {
                    setCustomId(ev.target.value);
                    setError(null);
                  }}
                />
              </Field>
            </div>

            <Field
              id="service-restart"
              label="程序退出后"
              hint={form.restart === 'never' ? undefined : '连续 8 次没能稳定运行就停止重试'}
            >
              <Select
                value={form.restart}
                onValueChange={(value) => update({ restart: value as ServiceRestartPolicy })}
              >
                <SelectTrigger id="service-restart" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(RESTART_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger className="flex cursor-pointer items-center gap-1 rounded text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <ChevronRight
                  className={cn('size-3.5 transition-transform', advancedOpen && 'rotate-90')}
                />
                更多设置
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-4 pt-3">
                <Field id="service-description" label="说明">
                  <Input
                    id="service-description"
                    value={form.description}
                    onChange={(ev) => update({ description: ev.target.value })}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-4">
                  <Field id="service-dir" label="工作目录">
                    <Input
                      id="service-dir"
                      className="font-mono"
                      spellCheck={false}
                      placeholder="/"
                      value={form.workingDirectory}
                      onChange={(ev) => update({ workingDirectory: ev.target.value })}
                    />
                  </Field>
                  <Field id="service-timeout" label="停止等待（秒）" hint="超时后强制终止，1 到 60">
                    <Input
                      id="service-timeout"
                      inputMode="numeric"
                      value={form.stopTimeoutSec}
                      onChange={(ev) => update({ stopTimeoutSec: ev.target.value })}
                    />
                  </Field>
                </div>
                <Field id="service-env" label="环境变量" hint="每行一个，写成 名称=值">
                  <textarea
                    id="service-env"
                    rows={3}
                    spellCheck={false}
                    className={TEXTAREA_CLASS}
                    value={form.environment}
                    onChange={(ev) => update({ environment: ev.target.value })}
                  />
                </Field>
              </CollapsibleContent>
            </Collapsible>

            <div className="flex flex-col gap-2">
              {canMakeExecutable && (
                <Label className="cursor-pointer text-xs font-normal">
                  <Checkbox
                    checked={makeExecutable}
                    onCheckedChange={(next) => setMakeExecutable(next === true)}
                  />
                  给程序添加可执行权限（通过文件管理上传的文件默认没有）
                </Label>
              )}
              {isNew && (
                <Label className="cursor-pointer text-xs font-normal">
                  <Checkbox
                    checked={startNow}
                    onCheckedChange={(next) => setStartNow(next === true)}
                  />
                  添加后立即启动
                </Label>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                <TriangleAlert className="mt-px size-3.5 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-4 border-t border-border/70 bg-muted/20 px-5 py-3">
            <span className="text-[11px] text-muted-foreground">
              {isNew ? '确认运行正常后，再到列表里打开开机自启' : ''}
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={busy || !complete}>
                {isNew ? '添加' : '保存'}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
