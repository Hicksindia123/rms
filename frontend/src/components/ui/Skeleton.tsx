import React from 'react';

import { cn } from '@/lib/utils';

/** Loading placeholder block with a shimmer (static when reduced motion is preferred). */
export const Skeleton: React.FC<{ className?: string }> = ({ className }) => (
  <span
    aria-hidden="true"
    className={cn(
      'kit-skeleton block rounded-input bg-[linear-gradient(90deg,hsl(var(--ink-100))_0%,hsl(var(--ink-50))_50%,hsl(var(--ink-100))_100%)] bg-[length:200%_100%] animate-shimmer motion-reduce:animate-none',
      className,
    )}
  />
);

/** A few lines of text placeholder; the last line is shorter. */
export const SkeletonText: React.FC<{ lines?: number; className?: string }> = ({
  lines = 3,
  className,
}) => (
  <span className={cn('flex flex-col gap-2', className)} aria-hidden="true">
    {Array.from({ length: lines }, (_, i) => (
      <Skeleton key={i} className={cn('h-3', i === lines - 1 ? 'w-2/3' : 'w-full')} />
    ))}
  </span>
);
