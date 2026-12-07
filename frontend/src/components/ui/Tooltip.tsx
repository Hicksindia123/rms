import React from 'react';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as RadixPopover from '@radix-ui/react-popover';

import { cn } from '@/lib/utils';

/**
 * Tooltip (DEC-79 kit, Radix): a hint for icon-only controls. It never replaces the control's
 * aria-label; it shows on hover and keyboard focus. Self-contained provider, so no app wrapper.
 */
export const Tooltip: React.FC<{
  content: React.ReactNode;
  children: React.ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
}> = ({ content, children, side = 'top' }) => (
  <RadixTooltip.Provider delayDuration={300} skipDelayDuration={150}>
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="kit-tooltip z-[1200] max-w-xs rounded-input bg-ink-900 px-2.5 py-1.5 text-xs font-medium text-surface shadow-elev-md animate-fade-in motion-reduce:animate-none"
        >
          {content}
          <RadixTooltip.Arrow className="fill-ink-900" />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  </RadixTooltip.Provider>
);

/** Popover (DEC-79 kit, Radix): small non-modal panel anchored to a trigger (Esc / outside
 * click close it, focus moves into it). */
export const Popover: React.FC<{
  trigger: React.ReactElement;
  children: React.ReactNode;
  /** Accessible name of the panel. */
  label: string;
  align?: 'start' | 'center' | 'end';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}> = ({ trigger, children, label, align = 'end', open, onOpenChange, className }) => (
  <RadixPopover.Root
    {...(open !== undefined ? { open } : {})}
    {...(onOpenChange ? { onOpenChange } : {})}
  >
    <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
    <RadixPopover.Portal>
      <RadixPopover.Content
        align={align}
        sideOffset={6}
        collisionPadding={8}
        aria-label={label}
        className={cn(
          'kit-popover z-[1100] w-[min(22rem,calc(100vw-1rem))] rounded-card border border-border bg-surface p-4 shadow-elev-lg animate-scale-in motion-reduce:animate-none focus-visible:outline-none',
          className,
        )}
      >
        {children}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  </RadixPopover.Root>
);
