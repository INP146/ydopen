import type { ReactNode } from 'react';
import type { DeviceSystemOverview } from '../../../shared/ipc.js';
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
    const activeRecipe = !overview.activeSlotHardened
      ? '—'
      : overview.release?.recipeId
        ? `${overview.release.recipeId} r${overview.release.recipeRev ?? 1}`
        : '早期版本';
    return [
      ['系统', `${overview.activeSlotHardened ? '硬化系统' : '原厂系统'} · OS ${overview.osVersion}`],
      ['配方', activeRecipe],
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
    ['系统', hardened === true ? '硬化系统' : hardened === false ? '原厂系统' : '未能识别'],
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
  libraryCounts,
  headerActions,
  nextAction,
}: {
  overview: DeviceSystemOverview | null | undefined;
  nextStep: NextStepKind;
  libraryCounts: { goldens: number; images: number; backups: number };
  headerActions: ReactNode;
  nextAction?: ReactNode;
}) {
  const [title, detail] = NEXT_STEP_TEXT[nextStep];
  const isWarning = nextStep === 'confirm-slot' || nextStep === 'link-golden';
  const activeSlotLabel = overview ? (overview.activeSlot === '_a' ? 'A' : 'B') : null;

  return (
    <Card className="overflow-hidden">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-semibold tracking-tight text-foreground">系统与备份</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
            <span
              className={cn(
                'size-1.5 rounded-full',
                !overview
                  ? 'bg-zinc-400 dark:bg-zinc-500'
                  : overview.activeSlotHardened
                    ? 'bg-emerald-500'
                    : 'bg-amber-500',
              )}
            />
            {overview
              ? `${overview.activeSlotHardened ? '硬化系统' : '原厂系统'} · 槽位 ${activeSlotLabel}`
              : '未连接'}
          </span>
          {overview && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground/90">
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  overview.otaDisabled ? 'bg-sky-500' : 'bg-amber-500',
                )}
              />
              {overview.otaDisabled ? 'OTA 已屏蔽' : 'OTA 未屏蔽'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">{headerActions}</div>
      </div>

      {/* A / B 双槽独立子卡片 */}
      <div className="grid grid-cols-1 gap-3.5 p-4 md:grid-cols-2">
        {(['_a', '_b'] as const).map((slot) => {
          const active = overview?.activeSlot === slot;
          const devPath = overview
            ? active
              ? overview.activeRootDev
              : overview.inactiveRootDev
            : null;
          return (
            <div
              key={slot}
              className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/70 bg-muted/15"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3.5 py-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {slot === '_a' ? 'A' : 'B'} 槽
                  </span>
                  {overview && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-background/60 px-2 py-0.5 text-[10.5px] font-medium text-foreground/90">
                      <span
                        className={cn(
                          'size-1.5 rounded-full',
                          active ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500',
                        )}
                      />
                      {active ? '正在运行' : '备用槽'}
                    </span>
                  )}
                </div>
                {devPath && (
                  <span className="font-mono text-[11px] text-muted-foreground">{devPath}</span>
                )}
              </div>

              {overview ? (
                <dl className="divide-y divide-border/50 px-3.5 text-xs">
                  {slotRows(slot, overview).map(([name, value]) => (
                    <div
                      key={name}
                      className="flex items-baseline justify-between gap-4 py-2"
                    >
                      <dt className="shrink-0 text-muted-foreground">{name}</dt>
                      <dd className="min-w-0 truncate text-right font-mono text-[11.5px] text-foreground tabular-nums">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <div className="flex h-24 items-center justify-center px-3.5 text-xs text-muted-foreground">
                  连接词典笔后显示槽位详情
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 底部状态与下一步引导栏 */}
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-3 border-t px-5 py-2.5',
          isWarning
            ? 'border-amber-500/30 bg-amber-500/[0.07]'
            : 'border-border/70 bg-muted/20',
        )}
      >
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              isWarning
                ? 'bg-amber-500'
                : nextStep === 'ready'
                  ? 'bg-emerald-500'
                  : 'bg-sky-500',
            )}
          />
          <span className="font-medium text-foreground">{title}</span>
          <span className="hidden text-muted-foreground sm:inline">·</span>
          <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">{detail}</span>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            母盘 {libraryCounts.goldens} · 镜像 {libraryCounts.images} · 备份{' '}
            {libraryCounts.backups}
          </span>
          {nextAction}
        </div>
      </div>
    </Card>
  );
}
