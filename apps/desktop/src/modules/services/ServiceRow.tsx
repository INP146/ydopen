import {
  FileText,
  MoreHorizontal,
  Pencil,
  Play,
  RotateCw,
  Square,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import type { ServiceAction, ServiceSummary } from '../../../shared/ipc.js';
import { Button } from '../../components/ui/button.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu.js';
import { Label } from '../../components/ui/label.js';
import { Switch } from '../../components/ui/switch.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip.js';
import { cn } from '../../lib/utils.js';
import {
  canDelete,
  describeFacts,
  describeState,
  isTransitional,
  logSourceForService,
  type ServiceTone,
} from './serviceModel.js';

export interface ServiceRowProps {
  service: ServiceSummary;
  agentOnline: boolean;
  disabled: boolean;
  /** 自定义服务被暂停，不能启动。 */
  startBlocked: boolean;
  onAction: (action: ServiceAction) => void;
  onEdit: () => void;
  onShowLog: () => void;
  onDelete: () => void;
}

const STATE_DOT_CLASS: Record<ServiceTone, string> = {
  success: 'bg-emerald-500',
  info: 'bg-sky-500',
  warning: 'bg-amber-500',
  danger: 'bg-red-500',
  secondary: 'bg-zinc-400 dark:bg-zinc-500',
};

export function ServiceRow({
  service,
  agentOnline,
  disabled,
  startBlocked,
  onAction,
  onEdit,
  onShowLog,
  onDelete,
}: ServiceRowProps) {
  const state = describeState(service.state);
  const transitional = isTransitional(service);
  const switchId = `service-autostart-${service.id}`;
  const facts = describeFacts(service);
  const deletable = canDelete(service);
  const hasLog = logSourceForService(service) !== null;

  return (
    <div className="flex flex-col gap-2 px-5 py-3.5 transition-colors hover:bg-muted/20">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-foreground">{service.name}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground/90">
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  STATE_DOT_CLASS[state.tone],
                  transitional && 'animate-pulse',
                )}
              />
              {state.label}
            </span>
            {service.needsRestart && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <span className="size-1.5 rounded-full bg-amber-500" />
                待重启生效
              </span>
            )}
          </div>
          {service.description && (
            <span className="text-xs text-muted-foreground">{service.description}</span>
          )}
          {facts && (
            <span className="font-mono text-[11px] text-muted-foreground/85 tabular-nums">
              {facts}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {agentOnline && (
            <div className="flex items-center gap-2 pr-1">
              <Switch
                id={switchId}
                checked={service.enabled}
                disabled={disabled}
                onCheckedChange={(next) => onAction(next ? 'enable' : 'disable')}
              />
              <Label
                htmlFor={switchId}
                className="cursor-pointer text-xs font-normal text-muted-foreground select-none"
              >
                开机自启
              </Label>
            </div>
          )}

          <div className="flex items-center gap-1">
            {service.active ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-w-[68px]"
                disabled={disabled}
                onClick={() => onAction('stop')}
              >
                <Square className="size-3" />
                停止
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-w-[68px]"
                disabled={disabled || startBlocked}
                onClick={() => onAction('start')}
              >
                <Play className="size-3" />
                启动
              </Button>
            )}

            {agentOnline && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={disabled || startBlocked || !service.active}
                    onClick={() => onAction('restart')}
                    aria-label={`重启 ${service.name}`}
                  >
                    <RotateCw className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>重启服务</TooltipContent>
              </Tooltip>
            )}

            {hasLog ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={onShowLog}
                    aria-label={`查看 ${service.name} 日志`}
                  >
                    <FileText className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>查看日志</TooltipContent>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled
                      aria-label={`${service.name} 无独立日志`}
                    >
                      <FileText className="size-3.5" />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>该服务无独立日志</TooltipContent>
              </Tooltip>
            )}

            {service.kind === 'custom' && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${service.name} 更多操作`}
                  >
                    <MoreHorizontal className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem onSelect={onShowLog}>
                    <FileText className="size-3.5" />
                    查看日志
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={disabled} onSelect={onEdit}>
                    <Pencil className="size-3.5" />
                    编辑配置
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={disabled || !deletable}
                    onSelect={onDelete}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                    {deletable ? '删除服务' : '停止后可删除'}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </div>

      {service.lastError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span>{service.lastError}</span>
        </div>
      )}
    </div>
  );
}
