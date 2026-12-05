import {
  Bell,
  CheckSquare,
  LayoutDashboard,
  Package,
  PlusCircle,
  type LucideIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';

import type { NavTab } from './navigation';

interface Item {
  tab: NavTab;
  /** Accessible name (tests use it) and visible text. */
  ariaLabel: string;
  text: string;
  icon: LucideIcon;
}

/**
 * Phone bottom navigation (≤ 640 px; P4-06, restyled DEC-79): ink bar, icon + label, active pill,
 * safe-area padding. Its height is --bottom-bar-h (tokens.css) so sticky bars sit above it. Same
 * items and permission conditions as before.
 */
export function MobileBottomBar({
  activeTab,
  canViewGs,
  canCreateGs,
  canViewDashboard,
  onTab,
}: {
  activeTab: NavTab;
  canViewGs: boolean;
  canCreateGs: boolean;
  canViewDashboard: boolean;
  onTab: (tab: NavTab) => void;
}) {
  const items: Item[] = [
    { tab: 'mywork', ariaLabel: 'My Work', text: 'My Work', icon: CheckSquare },
    ...(canViewGs
      ? [{ tab: 'gs' as const, ariaLabel: 'Goods Slips', text: 'Goods Slips', icon: Package }]
      : []),
    ...(canCreateGs
      ? [{ tab: 'gs-new' as const, ariaLabel: 'New GS', text: '+ New', icon: PlusCircle }]
      : []),
    ...(canViewDashboard
      ? [
          {
            tab: 'dashboard' as const,
            ariaLabel: 'Dashboard',
            text: 'Dashboard',
            icon: LayoutDashboard,
          },
        ]
      : []),
    { tab: 'notifications', ariaLabel: 'Notifications', text: 'Alerts', icon: Bell },
  ];
  return (
    <nav
      className="mobile-bottom-bar no-print"
      aria-label="Mobile Navigation"
      data-testid="mobile-bottom-bar"
    >
      {items.map((it) => {
        const Icon = it.icon;
        const active = activeTab === it.tab;
        return (
          <button
            key={it.tab}
            type="button"
            className={cn('mobile-bottom-bar__item', active && 'mobile-bottom-bar__item--active')}
            aria-current={active ? 'page' : undefined}
            onClick={() => {
              onTab(it.tab);
            }}
            aria-label={it.ariaLabel}
          >
            <Icon size={18} aria-hidden="true" />
            <span>{it.text}</span>
          </button>
        );
      })}
    </nav>
  );
}
