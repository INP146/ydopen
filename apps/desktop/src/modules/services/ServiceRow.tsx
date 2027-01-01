import { Play, RotateCw, Square, TriangleAlert } from 'lucide-react';
import type { ServiceAction, ServiceSummary } from '../../../shared/ipc.js';
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import { Label } from '../../components/ui/label.js';
import { Switch } from '../../components/ui/switch.js';
import { canDelete, describeFacts, describeState } from './serviceModel.js';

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
  const switchId = `service-autostart-${service.id}`;
  const facts = describeFacts(service);

  return (
    <div className="flex flex-col gap-2 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-foreground">{service.name}</span>
            <Badge variant={state.tone}>{state.label}</Badge>
          </div>
          {service.description && (
            <span className="text-xs text-muted-foreground">{service.description}</span>
          )}
          {facts && <span className="font-mono text-[11px] text-muted-foreground">{facts}</span>}
          {service.kind === 'custom' && (
            <div className="-ml-2 flex items-center">
              <Button type="button" variant="ghost" size="xs" onClick={onShowLog}>
                日志
              </Button>
              <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={onEdit}>
                编辑
              </Button>
              {/* 禁用的按钮不响应悬停，提示放在外层 */}
              <span title={canDelete(service) ? undefined : '停止服务后才能删除'}>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={disabled || !canDelete(service)}
                  onClick={onDelete}
                >
                  删除
                </Button>
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-4">
          {agentOnline && (
            <div className="flex items-center gap-2">
              <Label htmlFor={switchId} className="cursor-pointer text-xs text-muted-foreground">
                开机自启
              </Label>
              <Switch
                id={switchId}
                checked={service.enabled}
                disabled={disabled}
                onCheckedChange={(next) => onAction(next ? 'enable' : 'disable')}
              />
            </div>
          )}
          <div className="flex items-center gap-1.5">
            {service.active ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => onAction('stop')}
              >
                <Square />
                停止
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={disabled || startBlocked}
                onClick={() => onAction('start')}
              >
                <Play />
                启动
              </Button>
            )}
            {agentOnline && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled || startBlocked || !service.active}
                onClick={() => onAction('restart')}
              >
                <RotateCw />
                重启
              </Button>
            )}
          </div>
        </div>
      </div>

      {service.needsRestart && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          运行中的仍是修改前的设置，重启服务后生效。
        </p>
      )}

      {service.lastError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span>{service.lastError}</span>
        </div>
      )}
    </div>
  );
}
