import type { ReactNode } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Sun,
  type LucideIcon,
} from 'lucide-react';

import { LoadingState, Tooltip } from '@/components/ui';
import type { JourneyEntry } from '@/features/journey/api';
import { EntryIcon } from '@/features/journey/screens';
import type { ApiError } from '@/lib/api/client';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

import type { NavTab } from './navigation';
import { moduleOfEntry, type ModuleKey } from './modules';

export interface NavEntry {
  id: NavTab;
  label: string;
  icon: LucideIcon;
}

export interface SidebarProps {
  /** Phones / tablets: the off-canvas sheet is open. */
  open: boolean;
  /** Desktop: collapsed to the 72 px icon rail. */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  myWorkActive: boolean;
  onMyWork: () => void;
  journeyLoading: boolean;
  journeyError: ApiError | null;
  onRetryJourney: () => void;
  steps: JourneyEntry[];
  tools: JourneyEntry[];
  isEntryActive: (e: JourneyEntry) => boolean;
  onEntry: (e: JourneyEntry) => void;
  adminItems: NavEntry[];
  adminOpen: boolean;
  onToggleAdmin: () => void;
  activeTab: NavTab;
  onAdmin: (id: NavTab) => void;
}

/** One menu row: module-coloured icon chip, label, optional count, active pill + accent bar. */
function NavItem({
  label,
  icon,
  module,
  active,
  count,
  rail,
  testId,
  hint,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  module: ModuleKey;
  active: boolean;
  count?: number | null;
  rail: boolean;
  testId?: string;
  hint?: string | null;
  onClick: () => void;
}) {
  const btn = (
    <button
      type="button"
      className={cn('rms-nav-item', active && 'is-active')}
      data-testid={testId}
      aria-current={active ? 'page' : undefined}
      title={rail ? undefined : (hint ?? undefined)}
      onClick={onClick}
    >
      <span className="rms-nav-item__icon" data-module={module} aria-hidden="true">
        {icon}
      </span>
      <span className="rms-nav-item__label">{label}</span>
      {count !== null && count !== undefined && count > 0 ? (
        <span className="rms-nav-count" aria-label={`${String(count)} waiting`}>
          {count}
        </span>
      ) : null}
    </button>
  );
  return rail ? (
    <Tooltip content={label} side="right">
      {btn}
    </Tooltip>
  ) : (
    btn
  );
}

/**
 * Main navigation (DEC-79 §4.4). Desktop (≥ 1024 px): 264 px dark panel, collapsible to a 72 px
 * icon rail (persisted by the Shell) with tooltips. Below 1024 px: off-canvas sheet. Sections:
 * My Work · My Journey · Tools (labels / order / counts from GET /me/journey, AMD-22) ·
 * Administration (collapsed accordion, permission-based).
 */
export function Sidebar(p: SidebarProps) {
  const rail = p.collapsed;
  return (
    <aside
      className={cn('rms-sidebar no-print', p.open && 'is-open', rail && 'is-rail')}
      aria-label="Main Navigation"
    >
      <nav className="rms-sidebar__nav" aria-label="Main Navigation">
        <div className="rms-nav-group">
          <NavItem
            label="My Work"
            icon={<CheckSquare size={17} />}
            module="insight"
            active={p.myWorkActive}
            rail={rail}
            testId="nav-mywork"
            onClick={p.onMyWork}
          />
        </div>

        {p.journeyError ? (
          <div className="rms-nav-group" role="alert">
            <span className="rms-nav-heading">Menu unavailable</span>
            <NavItem
              label={`Retry${p.journeyError.requestId ? ` (${p.journeyError.requestId})` : ''}`}
              icon={<RotateCcw size={17} />}
              module="admin"
              active={false}
              rail={rail}
              onClick={p.onRetryJourney}
            />
          </div>
        ) : p.journeyLoading ? (
          <div className="rms-nav-group rms-nav-loading">
            <LoadingState label="Loading menu…" />
          </div>
        ) : null}

        {p.steps.length > 0 ? (
          <div className="rms-nav-group" data-testid="nav-journey">
            <span className="rms-nav-heading">My Journey</span>
            {p.steps.map((e) => (
              <NavItem
                key={e.code}
                label={e.label}
                icon={<EntryIcon code={e.code} />}
                module={moduleOfEntry(e)}
                active={p.isEntryActive(e)}
                count={e.count}
                rail={rail}
                testId={`nav-${e.code}`}
                hint={e.hint}
                onClick={() => {
                  p.onEntry(e);
                }}
              />
            ))}
          </div>
        ) : null}

        {p.tools.length > 0 ? (
          <div className="rms-nav-group" data-testid="nav-tools">
            <span className="rms-nav-heading">Tools</span>
            {p.tools.map((e) => (
              <NavItem
                key={e.code}
                label={e.label}
                icon={<EntryIcon code={e.code} />}
                module={moduleOfEntry(e)}
                active={p.isEntryActive(e)}
                count={e.count}
                rail={rail}
                testId={`nav-${e.code}`}
                hint={e.hint}
                onClick={() => {
                  p.onEntry(e);
                }}
              />
            ))}
          </div>
        ) : null}

        {p.adminItems.length > 0 ? (
          <div className="rms-nav-group">
            <button
              type="button"
              className="rms-nav-accordion"
              onClick={p.onToggleAdmin}
              aria-expanded={p.adminOpen}
            >
              <span className="rms-nav-accordion__label">Administration</span>
              {p.adminOpen ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
            </button>
            {p.adminOpen
              ? p.adminItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavItem
                      key={item.id}
                      label={item.label}
                      icon={<Icon size={17} />}
                      module="admin"
                      active={p.activeTab === item.id}
                      rail={rail}
                      onClick={() => {
                        p.onAdmin(item.id);
                      }}
                    />
                  );
                })
              : null}
          </div>
        ) : null}
      </nav>
      <div className="rms-sidebar__foot">
        <ThemeToggle />
        <button
          type="button"
          className="rms-nav-item rms-sidebar__collapse"
          aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-pressed={rail}
          onClick={p.onToggleCollapsed}
        >
          <span className="rms-nav-item__icon" aria-hidden="true">
            {rail ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </span>
          <span className="rms-nav-item__label">{rail ? 'Expand' : 'Collapse'}</span>
        </button>
      </div>
    </aside>
  );
}

/** Light / dark theme switch (DEC-79 Phase 9). Name stays "Dark mode"; aria-pressed = on. */
function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className="rms-nav-item rms-sidebar__theme"
      aria-pressed={dark}
      onClick={toggle}
    >
      <span className="rms-nav-item__icon" aria-hidden="true">
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </span>
      <span className="rms-nav-item__label">Dark mode</span>
    </button>
  );
}
