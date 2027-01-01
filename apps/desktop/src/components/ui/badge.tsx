import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../../lib/utils.js';

const badgeVariants = cva(
  'inline-flex items-center justify-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 [&>svg]:pointer-events-none transition-colors',
  {
    variants: {
      variant: {
        default:
          'border-transparent bg-primary text-primary-foreground',
        secondary:
          'border-border bg-secondary text-secondary-foreground',
        outline:
          'border-border text-muted-foreground bg-transparent',
        success:
          'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-500/25 dark:text-emerald-400',
        warning:
          'border-amber-600/25 bg-amber-500/10 text-amber-700 dark:border-amber-500/25 dark:text-amber-400',
        danger:
          'border-red-600/25 bg-red-500/10 text-red-700 dark:border-red-500/25 dark:text-red-400',
        info:
          'border-sky-600/25 bg-sky-500/10 text-sky-700 dark:border-sky-500/25 dark:text-sky-400',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
);

export interface BadgeProps
  extends React.ComponentProps<'span'>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { badgeVariants };
