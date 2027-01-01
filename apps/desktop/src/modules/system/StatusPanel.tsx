import type { ReactNode } from 'react';
import type { DeviceSystemOverview } from '../../../shared/ipc.js';
import { Badge } from '../../components/ui/badge.js';
import { Card } from '../../components/ui/card.js';
import { cn } from '../../lib/utils.js';
import { NEXT_STEP_TEXT, isActiveSlotSafe, type NextStepKind } from './nextStep.js';

function slotRows(
  slot: '_a' | '_b',
  overview: DeviceSystemOverview,
): Array<[name: string, value: string]> {
  const active = overview.activeSlot === slot;
  const entry = slot === '_a' ? overview.abState.slotA : overview.abState.slotB;
  const boot = overview.abState.crcValid
    ? `优先级 ${entry.priority} · 剩余尝试 ${entry.triesRemaining} 次`
    : '未初始化';
  if (active) {
    return [
      ['系统', `${overview.activeSlotHardened ? 'Ydopen' : '原厂'} · OS ${overview.osVersion}`],
      ['自动更新', overview.otaDisabled ? '已屏蔽' : '未屏蔽'],
      [
        '启动记录',
        overview.abState.crcValid
          ? `${boot} · ${isActiveSlotSafe(overview) ? '已确认' : '未确认'}`
          : boot,
      ],
    ];
  }
  const { inactiveSlotHardened: hardened, inactiveSlotRecipeId: recipe } = overview;
  return [
    ['系统', hardened === true ? 'Ydopen' : hardened === false ? '原厂' : '未能识别'],
    [
      '配方',
      hardened !== true
        ? '—'
        : recipe
          ? `${recipe} r${overview.inactiveSlotRecipeRev ?? 1}`
          : '早期版本',
    ],
    ['启动记录', boot],
  ];
}

export function StatusPanel({
  overview,
  nextStep,
  action,
}: {
  overview: DeviceSystemOverview | null | undefined;
  nextStep: NextStepKind;
  action: ReactNode;
}) {
  const [title, detail] = NEXT_STEP_TEXT[nextStep];
  return (
    <Card className="overflow-hidden">
      <div className="grid grid-cols-2 divide-x divide-border/80">
        {(['_a', '_b'] as const).map((slot) => {
          const active = overview?.activeSlot === slot;
          return (
            <div key={slot} className="flex flex-col gap-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-semibold text-foreground">
                  {slot === '_a' ? 'A' : 'B'} 槽
                </span>
                {overview && (
                  <Badge variant={active ? 'success' : 'outline'}>
                    {active ? '正在运行' : '备用'}
                  </Badge>
                )}
                {overview && (
                  <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                    {active ? overview.activeRootDev : overview.inactiveRootDev}
                  </span>
                )}
              </div>
              {overview ? (
                <dl className="grid grid-cols-[4rem_1fr] gap-x-2 gap-y-0.5 text-xs">
                  {slotRows(slot, overview).map(([name, value]) => (
                    <div key={name} className="contents">
                      <dt className="text-muted-foreground">{name}</dt>
                      <dd className="text-foreground tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <span className="text-xs text-muted-foreground">连接词典笔后显示</span>
              )}
            </div>
          );
        })}
      </div>
      <div
        className={cn(
          'flex items-center justify-between gap-4 border-t px-4 py-2.5',
          nextStep === 'confirm-slot' || nextStep === 'link-golden'
            ? 'border-amber-500/30 bg-amber-500/[0.08]'
            : 'border-border/80 bg-muted/40',
        )}
      >
        <div>
          <div className="text-xs font-semibold text-foreground">{title}</div>
          <div className="text-xs leading-relaxed text-muted-foreground">{detail}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">{action}</div>
      </div>
    </Card>
  );
}
