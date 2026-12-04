import React from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal } from 'lucide-react';

import { cn } from '@/lib/utils';

import { Button, type ButtonProps } from './Button';

export interface ActionMenuItem {
  id: string;
  /** Visible text = the item's accessible name (getByRole('menuitem', { name })). */
  label: string;
  onSelect: () => void;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}

export interface ActionMenuGroup {
  /** Section heading ("Workflow", "Documents", "Danger zone" …). */
  label?: string;
  items: ActionMenuItem[];
}

export interface ActionMenuProps {
  /** Accessible name of the trigger (e.g. "More actions"). */
  label: string;
  groups: ActionMenuGroup[];
  /** Visible trigger text; icon-only (⋯) when omitted. */
  triggerText?: React.ReactNode;
  triggerVariant?: ButtonProps['variant'];
  triggerSize?: ButtonProps['size'];
  align?: 'start' | 'end';
}

/**
 * Overflow menu (DEC-79 kit) on Radix DropdownMenu: keyboard (arrows, typeahead, Esc), focus
 * return, role=menu / menuitem. Items keep their labels as accessible names. Empty groups are
 * dropped; nothing renders when no item is left (no dead control, CLAUDE.md j).
 */
export const ActionMenu: React.FC<ActionMenuProps> = ({
  label,
  groups,
  triggerText,
  triggerVariant = 'outline',
  triggerSize = 'md',
  align = 'end',
}) => {
  const visible = groups.filter((g) => g.items.length > 0);
  if (visible.length === 0) return null;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          variant={triggerVariant}
          size={triggerSize}
          aria-label={triggerText ? undefined : label}
          className={triggerText ? undefined : 'btn--icon'}
          rightIcon={triggerText ? <MoreHorizontal size={16} aria-hidden="true" /> : undefined}
        >
          {triggerText ?? <MoreHorizontal size={18} aria-hidden="true" />}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={label}
          className="kit-menu z-[1100] min-w-[14rem] max-w-[calc(100vw-1rem)] rounded-card border border-border bg-surface p-1.5 shadow-elev-lg animate-scale-in motion-reduce:animate-none"
        >
          {visible.map((g, gi) => (
            <DropdownMenu.Group key={g.label ?? String(gi)}>
              {gi > 0 ? <DropdownMenu.Separator className="my-1.5 h-px bg-border" /> : null}
              {g.label ? (
                <DropdownMenu.Label className="px-2.5 pb-1 pt-1.5 text-overline uppercase text-foreground-muted">
                  {g.label}
                </DropdownMenu.Label>
              ) : null}
              {g.items.map((it) => (
                <DropdownMenu.Item
                  key={it.id}
                  disabled={it.disabled}
                  onSelect={() => {
                    it.onSelect();
                  }}
                  className={cn(
                    'flex min-h-[40px] cursor-pointer select-none items-center gap-2.5 rounded-input px-2.5 text-sm outline-none pointer-coarse:min-h-[44px]',
                    'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
                    it.danger
                      ? 'text-danger-fg data-[highlighted]:bg-danger-soft'
                      : 'text-ink-800 data-[highlighted]:bg-raised data-[highlighted]:text-ink-950',
                  )}
                >
                  {it.icon ? (
                    <span className="shrink-0 opacity-80" aria-hidden="true">
                      {it.icon}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">{it.label}</span>
                  {it.hint ? (
                    <span className="text-xs text-foreground-muted" aria-hidden="true">
                      {it.hint}
                    </span>
                  ) : null}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Group>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};
