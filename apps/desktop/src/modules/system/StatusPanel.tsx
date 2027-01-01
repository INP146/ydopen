import type { ReactNode } from 'react';
import type { DeviceSystemOverview } from '../../../shared/ipc.js';
import { Badge } from '../../components/ui/badge.js';
import { Card } from '../../components/ui/card.js';
import { cn } from '../../lib/utils.js';
import { isActiveSlotSafe, type NextStepKind } from './nextStep.js';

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

const NEXT_STEP_TEXT: Record<NextStepKind, [title: string, detail: string]> = {
  wireless: ['要备份或刷写，请改用 USB 连接', '无线连接下可以浏览备份和镜像，以及在电脑上升级母盘。'],
  connect: ['用 USB 连接词典笔', '取得控制权限后才能备份和刷写。电脑上的备份和镜像随时可以查看。'],
  'create-golden': ['下一步：创建原厂母盘', '母盘是刷回原厂系统的唯一依据，制作镜像也要用它。'],
  'link-golden': [
    '找不到原厂母盘',
    '词典笔已经在运行 Ydopen 系统，无法再导出母盘。请关联以前保存的备份。',
  ],
  'confirm-slot': [
    '当前系统还没有确认启动成功，暂时不能刷写',
    '请等词典笔进入主桌面，它会自动完成确认。如果一直没有变化，再到页面底部的“维护”中处理。',
  ],
  'build-image': ['下一步：制作镜像', '用原厂母盘制作一份 Ydopen 系统镜像，之后可以反复使用。'],
  flash: ['下一步：刷写镜像', '镜像会写入备用槽，当前系统保持不变，启动失败时会自动退回。'],
  'sync-standby': [
    '建议同步备用槽',
    '备用槽还是原厂系统。写入同样的镜像后，意外退回时也不会丢失控制权限。',
  ],
  'standby-unknown': ['当前系统正常', '没有读到备用槽的系统信息。'],
  ready: ['两个系统槽都已就绪', '任何一个启动失败，都可以退回另一个。'],
};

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
