import { useState, type ReactNode } from 'react';
import { Layers, LogOut, Menu, Search } from 'lucide-react';

import hicksLogo from '@/assets/logo.png';
import { Avatar, Kbd } from '@/components/ui';

export interface TopbarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Breadcrumb of the current page: [section, page] (labels from the menu). */
  crumbs: Array<{ label: string }>;
  onOpenSearch: () => void;
  /** Notification bell (rendered by the Shell). */
  bell: ReactNode;
  user: { name: string; email: string | null; role: string } | null;
  onSignOut: () => void;
}

/**
 * Topbar (DEC-79 §4.4): 60 px translucent bar (56 px on phones). Left: menu (below 1024 px),
 * brand, breadcrumb. Centre: search field that opens the command palette (Ctrl / ⌘ K, "/").
 * Right: bell and the profile pill with Sign out (always visible; tests rely on both).
 */
export function Topbar({
  sidebarOpen,
  onToggleSidebar,
  crumbs,
  onOpenSearch,
  bell,
  user,
  onSignOut,
}: TopbarProps) {
  const [logoError, setLogoError] = useState(false);
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  return (
    <header className="rms-topbar no-print">
      <div className="rms-topbar__left">
        <button
          type="button"
          className="rms-icon-btn rms-topbar__menu"
          onClick={onToggleSidebar}
          aria-label="Toggle navigation menu"
          aria-expanded={sidebarOpen}
          title="Toggle menu"
        >
          <Menu size={18} aria-hidden="true" />
        </button>
        <div className="rms-brand">
          <span className="rms-brand__logo" title="Hicks India Limited">
            {!logoError ? (
              <img
                src={hicksLogo}
                alt="Hicks India"
                onError={() => {
                  setLogoError(true);
                }}
              />
            ) : (
              <Layers size={18} aria-hidden="true" />
            )}
          </span>
          <span className="rms-brand__text">
            <span className="rms-brand__name">Replacement Management System</span>
            <span className="rms-brand__company">Hicks India Limited</span>
          </span>
        </div>
        {crumbs.length > 0 ? (
          <nav aria-label="Breadcrumb" className="rms-breadcrumb">
            <ol>
              {crumbs.map((c, i) => (
                <li key={c.label} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
                  {c.label}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
      </div>

      <div className="rms-topbar__center">
        <button
          type="button"
          className="rms-search-trigger"
          onClick={onOpenSearch}
          aria-label="Search (Ctrl K)"
          aria-haspopup="dialog"
        >
          <Search size={16} aria-hidden="true" />
          <span className="rms-search-trigger__text">Search anything…</span>
          <span className="rms-search-trigger__kbd" aria-hidden="true">
            <Kbd>{mac ? '⌘' : 'Ctrl'}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
      </div>

      <div className="rms-topbar__right">
        {bell}
        {user ? (
          <div className="saas-profile-pill">
            <Avatar name={user.name} size="sm" className="rms-profile__avatar" />
            <div className="rms-profile__text" title={user.email ?? undefined}>
              <span className="rms-profile__name">{user.name}</span>
              <span className="rms-profile__role">{user.role}</span>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              className="rms-signout"
              title="Sign out of RMS"
            >
              <LogOut size={14} aria-hidden="true" />
              <span className="rms-signout__text">Sign out</span>
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
