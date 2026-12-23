import { createElement, lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  Layers,
  Undo2,
  ListChecks,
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
  Receipt,
  ShieldCheck,
  LayoutTemplate,
  BellRing,
  Columns3,
  Loader2,
  Route,
  Warehouse,
} from 'lucide-react';
import { parseHashQuery, useHashRoute } from '@/app/router';
import { LoadingState } from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';
import { ChangePasswordScreen } from '@/features/auth/ChangePasswordScreen';
import { LoginForm } from '@/features/auth/LoginForm';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import type { AppNotification } from '@/features/notifications/api';
import { notificationPath } from '@/features/notifications/links';
import { CommandPalette, type PaletteEntry } from '@/features/search/CommandPalette';
import { QrScanModal } from '@/features/search/QrScanModal';
import { fetchMyJourney, type JourneyEntry } from '@/features/journey/api';
import { EntryIcon, entryPath, entryTab } from '@/features/journey/screens';
import { AppRoutes } from '@/app/routes';
import { ADMIN_TABS, STATIC_TABS, type NavTab } from '@/app/navigation';
import { MobileBottomBar } from '@/app/MobileBottomBar';
import { moduleOfRoute } from '@/app/modules';
import { Sidebar, type NavEntry } from '@/app/Sidebar';
import { Topbar } from '@/app/Topbar';

const RAIL_KEY = 'rms.sidebar.rail';

function readRail(): boolean {
  try {
    return window.localStorage.getItem(RAIL_KEY) === '1';
  } catch (err) {
    console.warn('Sidebar preference unavailable', err);
    return false;
  }
}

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
  // DEC-79: desktop sidebar collapsed to the icon rail (remembered on this device).
  const [rail, setRail] = useState<boolean>(readRail);
  const toggleRail = () => {
    setRail((r) => {
      const next = !r;
      try {
        window.localStorage.setItem(RAIL_KEY, next ? '1' : '0');
      } catch (err) {
        console.warn('Sidebar preference not saved', err);
      }
      return next;
    });
  };
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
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
      ? [{ id: 'outcome-heads' as const, label: 'Received-Back Heads', icon: Undo2 }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'department-reasons' as const, label: 'Department Reasons', icon: ListChecks }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'verdict-rules' as const, label: 'Verdict Rules', icon: ShieldCheck }]
      : []),
    ...(signedIn && (can('config', 'view') || isSuperAdmin)
      ? [{ id: 'invoice-credit-notes' as const, label: 'Calculation Sheet CNs', icon: Receipt }]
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

  const appSignedIn = signedIn && !me?.profile.must_change_password;

  // DEC-79: Ctrl / Cmd K or "/" (outside text fields) opens the command palette.
  useEffect(() => {
    if (!appSignedIn) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if ((e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [appSignedIn]);

  // Palette "Go to" entries = the menu the user sees (labels from GET /me/journey + admin items).
  const paletteEntries: PaletteEntry[] = [
    ...journeySteps.map((e) => ({
      id: e.code,
      label: e.label,
      group: 'My Journey',
      path: entryPath(e),
      icon: createElement(EntryIcon, { code: e.code }),
    })),
    ...journeyTools.map((e) => ({
      id: e.code,
      label: e.label,
      group: 'Tools',
      path: entryPath(e),
      icon: createElement(EntryIcon, { code: e.code }),
    })),
    ...adminItems.map((a) => ({
      id: a.id,
      label: a.label,
      group: 'Administration',
      path: `/${a.id}`,
      icon: createElement(a.icon, { size: 16, 'aria-hidden': true }),
    })),
  ];

  // Breadcrumb: the menu section + label of the current page (labels from the menu).
  const activeEntry = [...journeySteps, ...journeyTools].find(isEntryActive);
  const activeAdmin = adminItems.find((a) => a.id === activeTab);
  const crumbs = activeEntry
    ? [
        { label: activeEntry.kind === 'STEP' ? 'My Journey' : 'Tools' },
        { label: activeEntry.label },
      ]
    : activeAdmin
      ? [{ label: 'Administration' }, { label: activeAdmin.label }]
      : activeTab === 'mywork' && !journeyParam
        ? [{ label: 'My Work' }]
        : [];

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
    <div className={rail ? 'app-shell is-rail' : 'app-shell'}>
      <Topbar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => {
          setSidebarOpen((prev) => !prev);
        }}
        crumbs={crumbs}
        onOpenSearch={() => {
          setPaletteOpen(true);
        }}
        bell={
          me ? (
            <NotificationBell
              userId={me.profile.id}
              onOpen={(n) => {
                openNotification(n);
              }}
              onViewAll={() => {
                navigate('/notifications');
              }}
            />
          ) : null
        }
        user={
          me
            ? { name: me.profile.full_name, email: me.profile.email ?? null, role: roleTitle }
            : null
        }
        onSignOut={() => {
          void signOut();
        }}
      />

      {sidebarOpen ? (
        <div
          className="rms-backdrop no-print"
          onClick={() => {
            setSidebarOpen(false);
          }}
          aria-hidden="true"
        />
      ) : null}

      <div className="rms-layout">
        <Sidebar
          open={sidebarOpen}
          collapsed={rail}
          onToggleCollapsed={toggleRail}
          myWorkActive={activeTab === 'mywork' && !journeyParam}
          onMyWork={() => {
            setActiveTab('mywork');
            setSidebarOpen(false);
          }}
          journeyLoading={!journey && !journeyError}
          journeyError={journeyError}
          onRetryJourney={reloadJourney}
          steps={journeySteps}
          tools={journeyTools}
          isEntryActive={isEntryActive}
          onEntry={(e) => {
            navigate(entryPath(e));
            setSidebarOpen(false);
          }}
          adminItems={adminItems}
          adminOpen={adminOpen}
          onToggleAdmin={() => {
            setAdminExpanded((prev) => !prev);
          }}
          activeTab={activeTab}
          onAdmin={(id) => {
            setActiveTab(id);
            setSidebarOpen(false);
          }}
        />

        {/* Main Container: data-module sets the page's accent colour (DEC-79 3.3). */}
        <main className="saas-main" data-module={moduleOfRoute(segments)}>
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

      <MobileBottomBar
        activeTab={activeTab}
        canViewGs={can('goods_slips', 'view')}
        canCreateGs={can('goods_slips', 'create')}
        canViewDashboard={can('dashboards', 'view')}
        onTab={setActiveTab}
      />

      <CommandPalette
        isOpen={paletteOpen}
        onClose={() => {
          setPaletteOpen(false);
        }}
        onNavigate={navigate}
        entries={paletteEntries}
        onScanQr={() => {
          setQrOpen(true);
        }}
      />
      <QrScanModal
        isOpen={qrOpen}
        onClose={() => {
          setQrOpen(false);
        }}
        onNavigate={navigate}
      />
    </div>
  );
}
