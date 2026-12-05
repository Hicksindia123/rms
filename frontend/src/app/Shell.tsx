import { lazy, Suspense, useCallback, useState } from 'react';
import {
  type LucideIcon,
  Layers,
  CheckSquare,
  Users,
  Shield,
  FileCode,
  GitMerge,
  Database,
  Sliders,
  Hash,
  Settings,
  Printer,
  FileClock,
  ShieldCheck,
  LayoutTemplate,
  BellRing,
  Columns3,
  LogOut,
  UserRound,
  LogIn,
  Menu,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  Route,
  Warehouse,
} from 'lucide-react';
import { parseHashQuery, useHashRoute } from '@/app/router';
import hicksLogo from '@/assets/logo.png';
import { LoadingState } from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';
import { ChangePasswordScreen } from '@/features/auth/ChangePasswordScreen';
import { LoginForm } from '@/features/auth/LoginForm';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import type { AppNotification } from '@/features/notifications/api';
import { notificationPath } from '@/features/notifications/links';
import { GlobalSearchBar } from '@/features/search/GlobalSearchBar';
import { fetchMyJourney, type JourneyEntry } from '@/features/journey/api';
import { EntryIcon, entryPath, entryTab } from '@/features/journey/screens';
import { AppRoutes } from '@/app/routes';
import { ADMIN_TABS, STATIC_TABS, type NavTab } from '@/app/navigation';

/** Portal shell: topbar, sidebar, main content, phone bottom bar (moved from App.tsx,
 * DEC-79 Phase 3). Same hash routes, RequireAuth, must-change-password gate, journey fetch. */
// DEC-79 §4.3: component gallery at #/__ui, development builds only (import.meta.env.DEV is false
// in production, so the dynamic import is dropped from the bundle).
const UiGallery = import.meta.env.DEV
  ? lazy(() => import('@/app/dev/UiGallery').then((m) => ({ default: m.UiGallery })))
  : null;

export function Shell() {
  const { status, me, can, signOut } = useAuth();
  const [segments, navigate] = useHashRoute();
  const [first, second, third] = segments;
  const hashQuery = parseHashQuery(window.location.hash);
  const signedIn = status === 'signed-in';
  // Phase 10 (AMD-22): a signed-in user without a route lands on My Work (their journey home).
  const activeTab: NavTab =
    first === 'gs'
      ? second === 'new'
        ? 'gs-new'
        : 'gs'
      : (first === 'admin' && second === 'audit') || first === 'audit'
        ? 'audit'
        : first && STATIC_TABS.has(first)
          ? (first as NavTab)
          : signedIn
            ? 'mywork'
            : 'login';
  const setActiveTab = (tab: NavTab) => {
    navigate(
      tab === 'gs'
        ? '/gs'
        : tab === 'gs-new'
          ? '/gs/new'
          : tab === 'audit'
            ? '/admin/audit'
            : `/${tab}`,
    );
  };
  const roleCodes = me?.roles.map((r) => r.code) ?? [];
  const isSuperAdmin = Boolean(me?.profile.is_super_admin);
  const isCoordinatorOrAdmin =
    isSuperAdmin || roleCodes.includes('TECHNICIAN_COORDINATOR') || roleCodes.includes('ADMIN');
  const isSpmOrAdmin =
    isSuperAdmin || roleCodes.includes('SPARE_PARTS_MANAGER') || roleCodes.includes('ADMIN');
  const isAdminOrRm =
    isSuperAdmin || roleCodes.includes('ADMIN') || roleCodes.includes('REPLACEMENT_MANAGER');

  // Bell / notification centre → the screen where the notification is acted on (P4-03 links.ts).
  const openNotification = (n: AppNotification): boolean => {
    const path = notificationPath(n, can);
    if (path) navigate(path);
    return path !== null;
  };

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [logoError, setLogoError] = useState(false);
  // Phase 10: rarely used admin items start collapsed; open while an admin screen is shown.
  const [adminExpanded, setAdminExpanded] = useState(false);
  const adminOpen = adminExpanded || ADMIN_TABS.has(activeTab);

  // Phase 10 (AMD-22): the menu + counts; refetched when the user moves to another section, so
  // the counts follow the work just done.
  // P1-05 / DEC-50: nothing but /me is reachable until a temporary password is replaced.
  const appReady = signedIn && !me?.profile.must_change_password;
  const journeyFetcher = useCallback(
    () =>
      appReady
        ? fetchMyJourney().then((j) => ({ j, at: Date.now(), section: first ?? '' }))
        : Promise.resolve(null),
    [appReady, first],
  );
  const journeyQuery = useApiQuery(journeyFetcher);
  const journey = journeyQuery.data?.j ?? null;
  const journeyError = journeyQuery.error;
  const reloadJourney = journeyQuery.reload;

  const roleTitle = me?.roles[0]?.name ?? (isSuperAdmin ? 'Super Admin' : 'Staff');

  type NavEntry = {
    id: NavTab;
    label: string;
    icon: LucideIcon;
  };

  // Change plan Phase 10 (AMD-22): the role's menu comes from DB config (GET /me/journey), in the
  // order of its working journey; steps then tools. On-hold modules (AMD-21) are left out by the
  // API. Admin items below stay permission-based and collapsed (rarely used).
  const journeySteps = (journey?.entries ?? []).filter((e) => e.kind === 'STEP');
  const journeyTools = (journey?.entries ?? []).filter((e) => e.kind === 'TOOL');
  const journeyParam = activeTab === 'mywork' ? hashQuery.get('journey') : null;
  const isEntryActive = (e: JourneyEntry): boolean => {
    if (e.screen_key === 'journey-queue') return journeyParam === e.code;
    if (e.screen_key === 'gs-new') return activeTab === 'gs-new';
    if (e.screen_key === 'gs-list') return activeTab === 'gs';
    // DEC-73: '/ecom-returns/new' (gate entry) and '/ecom-returns' (list) share a first segment.
    if (e.screen_key === 'ecom-return-new') return activeTab === 'ecom-returns' && second === 'new';
    if (e.screen_key === 'ecom-returns') return activeTab === 'ecom-returns' && second !== 'new';
    // '/admin/audit' is the audit tab; every other entry's first path segment is its tab.
    return entryTab(e) === (activeTab === 'audit' ? 'admin' : activeTab);
  };

  const renderJourneyBtn = (e: JourneyEntry) => {
    const active = isEntryActive(e);
    return (
      <button
        key={e.code}
        type="button"
        className={`saas-nav-item ${active ? 'active' : ''}`}
        data-testid={`nav-${e.code}`}
        title={e.hint ?? undefined}
        onClick={() => {
          navigate(entryPath(e));
          setSidebarOpen(false);
        }}
      >
        <EntryIcon code={e.code} />
        <span className="saas-nav-item__label">{e.label}</span>
        {e.count !== null && e.count > 0 ? (
          <span
            className={`saas-nav-count ${active ? 'saas-nav-count--active' : ''}`}
            aria-label={`${String(e.count)} waiting`}
          >
            {e.count}
          </span>
        ) : null}
      </button>
    );
  };

  const adminItems: NavEntry[] = [
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'role-journeys' as const, label: 'Role Journeys', icon: Route }]
      : []),
    ...(signedIn && (can('intermediate_stores', 'view') || isSuperAdmin)
      ? [{ id: 'intermediate-stores' as const, label: 'Intermediate Stores', icon: Warehouse }]
      : []),
    ...(signedIn && (can('users', 'view') || isSuperAdmin)
      ? [{ id: 'users' as const, label: 'Users', icon: Users }]
      : []),
    ...(signedIn && (can('roles', 'view') || isSuperAdmin)
      ? [{ id: 'permissions' as const, label: 'Permission Matrix', icon: Shield }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'forms' as const, label: 'Form Builder', icon: FileCode }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'workflow' as const, label: 'Workflow Designer', icon: GitMerge }]
      : []),
    ...(signedIn && (can('masters', 'view') || isSuperAdmin)
      ? [{ id: 'masters' as const, label: 'Masters', icon: Database }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'options' as const, label: 'Option Sets', icon: Sliders }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'field-profiles' as const, label: 'Item Field Profiles', icon: Layers }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'numbering' as const, label: 'Number Series', icon: Hash }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'settings' as const, label: 'System Settings', icon: Settings }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'templates' as const, label: 'Print Templates', icon: Printer }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'history' as const, label: 'Config History', icon: FileClock }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'guards' as const, label: 'System Guards', icon: ShieldCheck }]
      : []),
    ...(signedIn && (can('dashboards', 'configure') || isSuperAdmin)
      ? [{ id: 'dashboard-config' as const, label: 'Dashboard Layouts', icon: LayoutTemplate }]
      : []),
    ...(signedIn && (can('notifications', 'configure') || isSuperAdmin)
      ? [{ id: 'notification-admin' as const, label: 'Notification Rules', icon: BellRing }]
      : []),
    ...(signedIn && ((can('reports', 'configure') && can('reports', 'view')) || isSuperAdmin)
      ? [{ id: 'report-columns' as const, label: 'Report Columns', icon: Columns3 }]
      : []),
  ];

  const renderNavBtn = (item: NavEntry) => {
    const Icon = item.icon;
    const isActive = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        className={`saas-nav-item ${isActive ? 'active' : ''}`}
        onClick={() => {
          setActiveTab(item.id);
          setSidebarOpen(false);
        }}
      >
        <Icon size={17} aria-hidden="true" />
        <span>{item.label}</span>
      </button>
    );
  };

  // DEC-79: dev-only component gallery (no API, no sign-in); not in production builds.
  if (UiGallery && first === '__ui') {
    return (
      <Suspense fallback={<LoadingState label="Loading gallery…" />}>
        <UiGallery />
      </Suspense>
    );
  }

  if (status === 'loading') {
    return (
      <div className="auth-root auth-root--loading" role="status" aria-live="polite">
        <Loader2 size={22} className="auth-spin" aria-hidden="true" />
        <span className="sr-only">Loading…</span>
      </div>
    );
  }

  // P1-05 / DEC-50: an admin-issued temporary password must be replaced before anything else.
  if (signedIn && me?.profile.must_change_password) {
    return <ChangePasswordScreen />;
  }

  if (!signedIn || activeTab === 'login') {
    return (
      <LoginForm
        onSuccess={() => {
          setActiveTab('mywork');
        }}
      />
    );
  }

  return (
    <div className="app-shell" style={{ minHeight: '100vh', overflowX: 'hidden' }}>
      {/* SaaS Sticky Topbar */}
      <header className="saas-topbar no-print">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <button
            type="button"
            className="saas-sidebar-toggle"
            onClick={() => {
              setSidebarOpen((prev) => !prev);
            }}
            aria-label="Toggle navigation menu"
            title="Toggle menu"
          >
            <Menu size={18} />
          </button>
          <div className="saas-brand">
            <div className="saas-logo-badge" title="Hicks India Limited">
              {!logoError ? (
                <img
                  src={hicksLogo}
                  alt="Hicks India"
                  className="saas-logo-img"
                  onError={() => {
                    setLogoError(true);
                  }}
                />
              ) : (
                <div className="saas-logo-icon" aria-hidden="true">
                  <Layers size={18} />
                </div>
              )}
            </div>
            <div className="saas-brand-text">
              <h1 className="saas-title">Replacement Management System</h1>
              <span className="saas-company-tag">Hicks India Limited</span>
            </div>
          </div>
        </div>

        <div style={{ flex: 1, maxWidth: '440px', margin: '0 1rem' }}>
          <GlobalSearchBar onNavigate={navigate} />
        </div>

        {/* Phase 10: no global "New Goods Slip" here; Gate Entry is the gate role's journey step. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          {me ? (
            <NotificationBell
              userId={me.profile.id}
              onOpen={(n) => {
                openNotification(n);
              }}
              onViewAll={() => {
                navigate('/notifications');
              }}
            />
          ) : null}

          {me ? (
            <div className="saas-profile-pill">
              <div className="saas-avatar-circle" title={me.profile.email ?? undefined}>
                <UserRound size={17} aria-hidden="true" />
              </div>
              <div className="saas-profile-name">
                <span className="saas-profile-name__name">{me.profile.full_name}</span>
                <span className="saas-profile-name__role">{roleTitle}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  void signOut();
                }}
                aria-label="Sign out"
                className="saas-btn-signout"
                title="Sign out of RMS"
              >
                <LogOut size={13} aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setActiveTab('login');
              }}
              style={{
                backgroundColor: '#1e293b',
                border: '1px solid #334155',
                color: '#f8fafc',
                borderRadius: '6px',
                padding: '0.4rem 0.85rem',
                fontSize: '0.8125rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                minHeight: '36px',
              }}
            >
              <LogIn size={15} />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </header>

      {sidebarOpen ? (
        <div
          className="saas-backdrop no-print"
          onClick={() => {
            setSidebarOpen(false);
          }}
          aria-hidden="true"
        />
      ) : null}

      <div className="saas-layout">
        <aside
          className={`saas-sidebar no-print ${sidebarOpen ? 'open' : ''}`}
          aria-label="Main Navigation"
        >
          <nav className="saas-sidebar-nav" aria-label="Main Navigation">
            <div className="saas-nav-group">
              <button
                type="button"
                className={`saas-nav-item ${activeTab === 'mywork' && !journeyParam ? 'active' : ''}`}
                data-testid="nav-mywork"
                onClick={() => {
                  setActiveTab('mywork');
                  setSidebarOpen(false);
                }}
              >
                <CheckSquare size={17} aria-hidden="true" />
                <span className="saas-nav-item__label">My Work</span>
              </button>
            </div>

            {journeyError ? (
              <div className="saas-nav-group" role="alert">
                <span className="saas-group-header">Menu unavailable</span>
                <button type="button" className="saas-nav-item" onClick={reloadJourney}>
                  <RotateCcw size={17} aria-hidden="true" />
                  <span className="saas-nav-item__label">
                    Retry{journeyError.requestId ? ` (${journeyError.requestId})` : ''}
                  </span>
                </button>
              </div>
            ) : !journey ? (
              <div className="saas-nav-group">
                <LoadingState label="Loading menu…" />
              </div>
            ) : null}

            {journeySteps.length > 0 ? (
              <div className="saas-nav-group" data-testid="nav-journey">
                <span className="saas-group-header">My Journey</span>
                {journeySteps.map(renderJourneyBtn)}
              </div>
            ) : null}

            {journeyTools.length > 0 ? (
              <div className="saas-nav-group" data-testid="nav-tools">
                <span className="saas-group-header">Tools</span>
                {journeyTools.map(renderJourneyBtn)}
              </div>
            ) : null}

            {adminItems.length > 0 ? (
              <div className="saas-nav-group">
                <button
                  type="button"
                  className="saas-accordion-header"
                  onClick={() => {
                    setAdminExpanded((prev) => !prev);
                  }}
                  aria-expanded={adminOpen}
                >
                  <span>Administration</span>
                  {adminOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                {adminOpen ? adminItems.map(renderNavBtn) : null}
              </div>
            ) : null}
          </nav>
        </aside>

        {/* Main Container */}
        <main className="saas-main">
          <AppRoutes
            activeTab={activeTab}
            second={second}
            third={third}
            segments={segments}
            hashQuery={hashQuery}
            navigate={navigate}
            setActiveTab={setActiveTab}
            can={can}
            me={me}
            isSuperAdmin={isSuperAdmin}
            isCoordinatorOrAdmin={isCoordinatorOrAdmin}
            isSpmOrAdmin={isSpmOrAdmin}
            isAdminOrRm={isAdminOrRm}
            openNotification={openNotification}
            journey={journey}
            journeyQuery={journeyQuery}
          />
        </main>
      </div>

      <nav
        className="mobile-bottom-bar no-print"
        aria-label="Mobile Navigation"
        data-testid="mobile-bottom-bar"
      >
        <button
          type="button"
          className={`mobile-bottom-bar__item ${activeTab === 'mywork' ? 'mobile-bottom-bar__item--active' : ''}`}
          onClick={() => {
            setActiveTab('mywork');
          }}
          aria-label="My Work"
        >
          <span>My Work</span>
        </button>
        {can('goods_slips', 'view') ? (
          <button
            type="button"
            className={`mobile-bottom-bar__item ${activeTab === 'gs' ? 'mobile-bottom-bar__item--active' : ''}`}
            onClick={() => {
              setActiveTab('gs');
            }}
            aria-label="Goods Slips"
          >
            <span>Goods Slips</span>
          </button>
        ) : null}
        {can('goods_slips', 'create') ? (
          <button
            type="button"
            className={`mobile-bottom-bar__item ${activeTab === 'gs-new' ? 'mobile-bottom-bar__item--active' : ''}`}
            onClick={() => {
              setActiveTab('gs-new');
            }}
            aria-label="New GS"
          >
            <span>+ New</span>
          </button>
        ) : null}
        {can('dashboards', 'view') ? (
          <button
            type="button"
            className={`mobile-bottom-bar__item ${activeTab === 'dashboard' ? 'mobile-bottom-bar__item--active' : ''}`}
            onClick={() => {
              setActiveTab('dashboard');
            }}
            aria-label="Dashboard"
          >
            <span>Dashboard</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`mobile-bottom-bar__item ${activeTab === 'notifications' ? 'mobile-bottom-bar__item--active' : ''}`}
          onClick={() => {
            setActiveTab('notifications');
          }}
          aria-label="Notifications"
        >
          <span>Alerts</span>
        </button>
      </nav>
    </div>
  );
}
