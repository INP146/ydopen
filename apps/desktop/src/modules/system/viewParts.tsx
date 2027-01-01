import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.js';

/** 单选卡：同一组选项只用一个圆点表达选中，不另加颜色 */
export function ChoiceCard({
  checked,
  disabled,
  onSelect,
  title,
  description,
}: {
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  description: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        checked ? 'border-foreground/50 bg-accent/60' : 'border-border hover:border-ring/60',
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
          checked ? 'border-foreground' : 'border-ring/70',
        )}
      >
        {checked && <span className="size-2 rounded-full bg-foreground" />}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        <span className="text-[11.5px] leading-relaxed text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}

export function ViewFooter({ hint, children }: { hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 border-t border-border px-5 py-2.5">
      <div className="min-w-0 text-[11.5px] leading-relaxed text-muted-foreground">{hint}</div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
