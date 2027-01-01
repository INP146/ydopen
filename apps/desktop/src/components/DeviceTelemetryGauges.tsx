import type { DeviceSystemOverview } from '../../shared/ipc.js';
import { formatUptime } from '../navigation.js';

export interface DeviceTelemetryGaugesProps {
  overview: DeviceSystemOverview | null;
  agentOnline: boolean;
  uptimeSec: number | null;
}

type MetricLevel = 'normal' | 'warn' | 'danger' | 'muted';

interface TelemetryMetricItem {
  id: string;
  title: string;
  valueText: string;
  subText: string;
  percent: number | null;
  level: MetricLevel;
}

const BAR_FILL_BY_LEVEL: Record<MetricLevel, string> = {
  normal: '#d4d4d8',
  warn: '#f59e0b',
  danger: '#ef4444',
  muted: '#3f3f46',
};

function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)}${units[idx]}`;
}

function clampPercent(val: number): number {
  return Math.max(0, Math.min(100, val));
}

function formatSlotLabel(slot: string): string {
  const cleaned = slot.replace(/^_/, '').toUpperCase();
  return `槽位 ${cleaned}`;
}

const COLUMN_X = [32, 260, 488, 716] as const;
const BAR_WIDTH = 188;

/**
 * 936×280 X8 实机屏幕极简硬件遥测面板（CPU / 内存 / 存储 / 负载）。
 * 采用与桌面端一致的克制黑白灰层级，仅在指标偏高或过载时以语义色提示。
 */
export function DeviceTelemetryGauges({
  overview,
  agentOnline,
  uptimeSec,
}: DeviceTelemetryGaugesProps) {
  const cores = overview?.cpuCores && overview.cpuCores > 0 ? overview.cpuCores : null;
  const cpuPct =
    typeof overview?.cpuUsagePercent === 'number' && Number.isFinite(overview.cpuUsagePercent)
      ? clampPercent(overview.cpuUsagePercent)
      : null;

  const totalMemMb = overview?.totalMemMb ?? 0;
  const availMemMb = overview?.availableMemMb ?? null;
  const usedMemMb =
    availMemMb !== null && totalMemMb >= availMemMb ? totalMemMb - availMemMb : null;
  const memPct =
    usedMemMb !== null && totalMemMb > 0
      ? clampPercent((usedMemMb / totalMemMb) * 100)
      : null;

  const totalDisk = overview?.totalUserdiskBytes ?? 0;
  const freeDisk = overview?.freeUserdiskBytes ?? 0;
  const usedDisk = totalDisk > freeDisk ? totalDisk - freeDisk : 0;
  const diskPct = totalDisk > 0 ? clampPercent((usedDisk / totalDisk) * 100) : null;

  const loadAvg = overview?.loadAvg ?? null;
  const load1 = loadAvg ? loadAvg[0] : null;
  const loadNormBase = cores ?? 2;
  const loadRatio = load1 !== null ? load1 / loadNormBase : null;
  const loadPct = loadRatio !== null ? clampPercent(loadRatio * 100) : null;

  const cpuLevel: MetricLevel =
    cpuPct === null
      ? 'muted'
      : cpuPct >= 90
        ? 'danger'
        : cpuPct >= 75
          ? 'warn'
          : 'normal';

  const memLevel: MetricLevel =
    memPct === null
      ? 'muted'
      : memPct >= 92
        ? 'danger'
        : memPct >= 80
          ? 'warn'
          : 'normal';

  const diskLevel: MetricLevel =
    diskPct === null
      ? 'muted'
      : diskPct >= 90
        ? 'danger'
        : diskPct >= 78
          ? 'warn'
          : 'normal';

  const loadLevel: MetricLevel =
    loadRatio === null
      ? 'muted'
      : loadRatio >= 1.25
        ? 'danger'
        : loadRatio >= 0.85
          ? 'warn'
          : 'normal';

  const metrics: TelemetryMetricItem[] = [
    {
      id: 'cpu',
      title: 'CPU',
      valueText: cpuPct !== null ? `${Math.round(cpuPct)}%` : '—',
      subText: cores ? `${cores} 核处理器` : '等待采样',
      percent: cpuPct,
      level: cpuLevel,
    },
    {
      id: 'ram',
      title: '内存',
      valueText: memPct !== null ? `${Math.round(memPct)}%` : '—',
      subText:
        usedMemMb !== null && totalMemMb > 0
          ? `${usedMemMb} / ${totalMemMb} MiB`
          : totalMemMb > 0
            ? `总计 ${totalMemMb} MiB`
            : '内存待检',
      percent: memPct,
      level: memLevel,
    },
    {
      id: 'disk',
      title: '存储',
      valueText: diskPct !== null ? `${Math.round(diskPct)}%` : '—',
      subText:
        totalDisk > 0
          ? `余 ${formatCompactBytes(freeDisk)} / ${formatCompactBytes(totalDisk)}`
          : freeDisk > 0
            ? `可用 ${formatCompactBytes(freeDisk)}`
            : '/userdisk',
      percent: diskPct,
      level: diskLevel,
    },
    {
      id: 'load',
      title: '负载',
      valueText: load1 !== null ? load1.toFixed(2) : '—',
      subText: loadAvg
        ? `5m ${loadAvg[1].toFixed(2)} · 15m ${loadAvg[2].toFixed(2)}`
        : '1m / 5m / 15m',
      percent: loadPct,
      level: loadLevel,
    },
  ];

  const statusLeft = agentOnline
    ? overview?.activeSlotHardened
      ? 'Ydopen · 运行中'
      : '原厂系统 · 运行中'
    : 'ADB 临时会话';

  const statusRightParts: string[] = [];
  if (overview?.activeSlot) {
    statusRightParts.push(formatSlotLabel(overview.activeSlot));
  }
  if (uptimeSec !== null) {
    statusRightParts.push(`运行 ${formatUptime(uptimeSec)}`);
  }

  return (
    <div className="relative h-full w-full bg-[#09090b]">
      <svg
        viewBox="0 0 936 280"
        className="block h-full w-full"
        role="img"
        aria-label="词典笔实时硬件遥测：CPU、内存、存储与系统负载"
      >
        <rect x="0" y="0" width="936" height="280" fill="#09090b" />

        {/* 顶部极简状态栏 */}
        <g>
          <circle
            cx="36"
            cy="26"
            r="3.5"
            fill={agentOnline ? '#10b981' : '#d97706'}
          />
          <text
            x="49"
            y="30.5"
            fill="#a1a1aa"
            fontSize="13"
            fontWeight="500"
            fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif"
          >
            {statusLeft}
          </text>

          {statusRightParts.length > 0 && (
            <text
              x="904"
              y="30.5"
              textAnchor="end"
              fill="#71717a"
              fontSize="12.5"
              fontWeight="500"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {statusRightParts.join('  ·  ')}
            </text>
          )}

          <line
            x1="32"
            y1="52"
            x2="904"
            y2="52"
            stroke="#1f1f24"
            strokeWidth="1"
          />
        </g>

        {/* 4 列极简线性指标面板 */}
        {metrics.map((m, idx) => {
          const x = COLUMN_X[idx]!;
          const fillWidth =
            m.percent !== null && m.percent > 0
              ? Math.max((BAR_WIDTH * m.percent) / 100, 4)
              : 0;
          const barColor = BAR_FILL_BY_LEVEL[m.level];

          return (
            <g key={m.id}>
              {idx > 0 && (
                <line
                  x1={x - 20}
                  y1="82"
                  x2={x - 20}
                  y2="240"
                  stroke="#1c1c21"
                  strokeWidth="1"
                />
              )}

              {/* 指标名称 */}
              <text
                x={x}
                y="104"
                fill="#a1a1aa"
                fontSize="13.5"
                fontWeight="500"
                fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif"
              >
                {m.title}
              </text>

              {/* 主数值 */}
              <text
                x={x}
                y="162"
                fill="#fafafa"
                fontSize="40"
                fontWeight="600"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                letterSpacing="-1"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {m.valueText}
              </text>

              {/* 极简细进度条 */}
              <rect
                x={x}
                y="188"
                width={BAR_WIDTH}
                height="5"
                rx="2.5"
                fill="#1f1f24"
              />
              {fillWidth > 0 && (
                <rect
                  x={x}
                  y="188"
                  width={fillWidth}
                  height="5"
                  rx="2.5"
                  fill={barColor}
                  style={{
                    transition: 'width 350ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                />
              )}

              {/* 辅助明细 */}
              <text
                x={x}
                y="224"
                fill="#71717a"
                fontSize="12.5"
                fontWeight="400"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {m.subText}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
