import {
  SERVICE_SSH,
  SERVICE_USB_ADB,
  type AppSnapshot,
  type ClearableDeviceLogSource,
  type ServiceAction,
  type ServiceState,
  type ServiceSummary,
} from '../../../shared/ipc.js';
import { formatUptime } from '../../navigation.js';

export type ServiceTone = 'success' | 'info' | 'warning' | 'danger' | 'secondary';

const STATES: Record<ServiceState, { label: string; tone: ServiceTone }> = {
  running: { label: '运行中', tone: 'success' },
  starting: { label: '启动中', tone: 'info' },
  stopping: { label: '停止中', tone: 'info' },
  waiting: { label: '等待连接', tone: 'info' },
  backoff: { label: '出错，重试中', tone: 'warning' },
  failed: { label: '无法运行', tone: 'danger' },
  stopped: { label: '已停止', tone: 'secondary' },
};

export function describeState(state: ServiceState): { label: string; tone: ServiceTone } {
  return STATES[state] ?? { label: state, tone: 'secondary' };
}

export function needsAttention(service: ServiceSummary): boolean {
  return service.state === 'backoff' || service.state === 'failed';
}

/** 状态很快会变，值得稍后再读一次。 */
export function isTransitional(service: ServiceSummary): boolean {
  return service.state === 'starting' || service.state === 'stopping';
}

/** 能否删除：必须已经停下，也不会马上自动启动。 */
export function canDelete(service: ServiceSummary): boolean {
  return service.kind === 'custom' && !service.active && !isRunningState(service.state);
}

/** 对应可在设备端读取与清空的日志源；无独立守护进程的服务返回 null。 */
export function logSourceForService(service: ServiceSummary): ClearableDeviceLogSource | null {
  if (service.kind === 'custom') return `service:${service.id}`;
  if (service.id === SERVICE_SSH) return 'sshd';
  if (service.id === SERVICE_USB_ADB) return 'adbd';
  return null;
}

function isRunningState(state: ServiceState): boolean {
  return state !== 'stopped' && state !== 'failed';
}

/** 一行运行信息。停止后改为说明上次为什么退出。 */
export function describeFacts(service: ServiceSummary): string {
  const exit = service.pid === null && !service.lastError ? service.lastExit : null;
  return [
    service.detail,
    service.pid !== null ? `PID ${service.pid}` : null,
    service.uptimeSec !== null ? `已运行 ${formatUptime(service.uptimeSec)}` : null,
    service.restarts > 0 ? `自动重启 ${service.restarts} 次` : null,
    exit ? `上次运行：${exit.reason}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function findService(snapshot: AppSnapshot, id: string): ServiceSummary | null {
  return snapshot.agent.services.find((s) => s.id === id) ?? null;
}

export interface ServiceConfirmation {
  title: string;
  body: string;
  confirmLabel: string;
}

/** 会断开当前连接，或让设备重启后无法远程进入的操作，需要先确认。 */
export function confirmationFor(
  service: ServiceSummary,
  action: ServiceAction,
  snapshot: AppSnapshot,
): ServiceConfirmation | null {
  const { transport } = snapshot.connection;
  const cutsConnection =
    action === 'stop' &&
    ((service.id === SERVICE_USB_ADB && transport === 'usb') ||
      (service.id === SERVICE_SSH && transport === 'wireless'));
  if (cutsConnection) {
    return {
      title: `停止 ${service.name}？`,
      body: `电脑正通过它连接词典笔，停止后连接会立即断开。${
        service.enabled
          ? '它已设为开机自启，重启词典笔后会恢复。'
          : '它没有设为开机自启，重启后也不会恢复。'
      }也可以在词典笔的 Ydopen 应用里重新启动。`,
      confirmLabel: '停止并断开',
    };
  }

  const otherChannelId =
    service.id === SERVICE_SSH
      ? SERVICE_USB_ADB
      : service.id === SERVICE_USB_ADB
        ? SERVICE_SSH
        : null;
  const other = otherChannelId ? findService(snapshot, otherChannelId) : null;
  if (action === 'disable' && other && !other.enabled) {
    return {
      title: `关闭 ${service.name} 的开机自启？`,
      body: `${other.name} 也没有设为开机自启。关闭后，词典笔重启时电脑将无法连接，只能先在词典笔的 Ydopen 应用里手动启动其中一项。`,
      confirmLabel: '仍要关闭',
    };
  }
  return null;
}
