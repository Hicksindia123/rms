import { lazy, Suspense, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { GoodsSlipDetailPage } from '@/features/goods-slips/GoodsSlipDetailPage';
import { GoodsSlipListPage } from '@/features/goods-slips/GoodsSlipListPage';
import { NewGoodsSlipPage } from '@/features/goods-slips/NewGoodsSlipPage';
import { MyWorkView } from '@/features/mywork/MyWorkView';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { DocumentQueuePage } from '@/features/accounts/DocumentQueuePage';
import { InspectionPage } from '@/features/inspection/InspectionPage';
import { ApprovalsPage } from '@/features/unboxing/ApprovalsPage';
import { ItemizationPage } from '@/features/itemization/ItemizationPage';
import { RmReviewPage } from '@/features/rm-review/RmReviewPage';
import { UnboxingPage } from '@/features/unboxing/UnboxingPage';
import { RmSegregationPage } from '@/features/rm-actions/RmSegregationPage';
import { HandoverPage } from '@/features/custody/HandoverPage';
import { TransferDetailPage } from '@/features/custody/TransferDetailPage';
import { TransfersPage } from '@/features/custody/TransfersPage';
import { toInventoryTab } from '@/features/inventory/rules';
import type { NavTab } from '@/app/navigation';
import { useAuth } from '@/features/auth/useAuth';
import type { AppNotification } from '@/features/notifications/api';
import type { MyJourney } from '@/features/journey/api';

// DEC-79 Phase 4: low-traffic screens split out of the main chunk (15 % bundle budget).
const GsTagPrintPage = lazy(() =>
  import('@/features/goods-slips/GsTagPrintPage').then((m) => ({ default: m.GsTagPrintPage })),
);
const ReplacementSlipPrintPage = lazy(() =>
  import('@/features/rm-actions/ReplacementSlipPrintPage').then((m) => ({
    default: m.ReplacementSlipPrintPage,
  })),
);
const TransferNotePrintPage = lazy(() =>
  import('@/features/custody/TransferNotePrintPage').then((m) => ({
    default: m.TransferNotePrintPage,
  })),
);
const TechnicianBoardPage = lazy(() =>
  import('@/features/servicing/TechnicianBoardPage').then((m) => ({
    default: m.TechnicianBoardPage,
  })),
);
const AllotBatchPage = lazy(() =>
  import('@/features/servicing/AllotBatchPage').then((m) => ({ default: m.AllotBatchPage })),
);
const ReceiveBatchPage = lazy(() =>
  import('@/features/servicing/ReceiveBatchPage').then((m) => ({ default: m.ReceiveBatchPage })),
);
const BatteryStockPage = lazy(() =>
  import('@/features/inventory/batteries/BatteryStockPage').then((m) => ({
    default: m.BatteryStockPage,
  })),
);
const InventoryPage = lazy(() =>
  import('@/features/inventory/InventoryPage').then((m) => ({ default: m.InventoryPage })),
);
const DailyAuditPage = lazy(() =>
  import('@/features/container-audit/DailyAuditPage').then((m) => ({ default: m.DailyAuditPage })),
);
const PendencyRegisterPage = lazy(() =>
  import('@/features/pendency/PendencyRegisterPage').then((m) => ({
    default: m.PendencyRegisterPage,
  })),
);
const FormBuilder = lazy(() =>
  import('@/features/config/forms/FormBuilder').then((m) => ({ default: m.FormBuilder })),
);
const DepartmentReasonsPage = lazy(() =>
  import('@/features/config/department-reasons/DepartmentReasonsPage').then((m) => ({
    default: m.DepartmentReasonsPage,
  })),
);
const VerdictRulesPage = lazy(() =>
  import('@/features/config/verdict-rules/VerdictRulesPage').then((m) => ({
    default: m.VerdictRulesPage,
  })),
);
const InvoiceCreditNotesPage = lazy(() =>
  import('@/features/config/invoice-credit-notes/InvoiceCreditNotesPage').then((m) => ({
    default: m.InvoiceCreditNotesPage,
  })),
);
const OutcomeHeadsPage = lazy(() =>
  import('@/features/config/outcome-heads/OutcomeHeadsPage').then((m) => ({
    default: m.OutcomeHeadsPage,
  })),
);
const ItemFieldProfilesPage = lazy(() =>
  import('@/features/config/field-profiles/ItemFieldProfilesPage').then((m) => ({
    default: m.ItemFieldProfilesPage,
  })),
);
const OptionSetsManager = lazy(() =>
  import('@/features/config/options/OptionSetsManager').then((m) => ({
    default: m.OptionSetsManager,
  })),
);
const WorkflowDesigner = lazy(() =>
  import('@/features/config/workflow/WorkflowDesigner').then((m) => ({
    default: m.WorkflowDesigner,
  })),
);
const NumberSeriesManager = lazy(() =>
  import('@/features/config/numbering/NumberSeriesManager').then((m) => ({
    default: m.NumberSeriesManager,
  })),
);
const SystemSettingsManager = lazy(() =>
  import('@/features/config/settings/SystemSettingsManager').then((m) => ({
    default: m.SystemSettingsManager,
  })),
);
const PrintTemplatesManager = lazy(() =>
  import('@/features/config/templates/PrintTemplatesManager').then((m) => ({
    default: m.PrintTemplatesManager,
  })),
);
const ConfigHistoryViewer = lazy(() =>
  import('@/features/config/history/ConfigHistoryViewer').then((m) => ({
    default: m.ConfigHistoryViewer,
  })),
);
const SystemGuardsViewer = lazy(() =>
  import('@/features/config/guards/SystemGuardsViewer').then((m) => ({
    default: m.SystemGuardsViewer,
  })),
);
const DashboardLayoutEditor = lazy(() =>
  import('@/features/admin/dashboard-config/DashboardLayoutEditor').then((m) => ({
    default: m.DashboardLayoutEditor,
  })),
);
const ReportColumnDefaultsEditor = lazy(() =>
  import('@/features/admin/report-columns/ReportColumnDefaultsEditor').then((m) => ({
    default: m.ReportColumnDefaultsEditor,
  })),
);
const ReportPrintPage = lazy(() =>
  import('@/features/reports/ReportPrintPage').then((m) => ({ default: m.ReportPrintPage })),
);
const ReportsCataloguePage = lazy(() =>
  import('@/features/reports/ReportsCataloguePage').then((m) => ({
    default: m.ReportsCataloguePage,
  })),
);
const ReportViewerPage = lazy(() =>
  import('@/features/reports/ReportViewerPage').then((m) => ({ default: m.ReportViewerPage })),
);
const UsersView = lazy(() =>
  import('@/features/users/UsersView').then((m) => ({ default: m.UsersView })),
);
const PermissionMatrixView = lazy(() =>
  import('@/features/users/PermissionMatrixView').then((m) => ({
    default: m.PermissionMatrixView,
  })),
);
const MastersView = lazy(() =>
  import('@/features/masters/MastersView').then((m) => ({ default: m.MastersView })),
);
const NotificationCentrePage = lazy(() =>
  import('@/features/notifications/NotificationCentrePage').then((m) => ({
    default: m.NotificationCentrePage,
  })),
);
const NotificationPreferencesPage = lazy(() =>
  import('@/features/notifications/NotificationPreferencesPage').then((m) => ({
    default: m.NotificationPreferencesPage,
  })),
);
const NotificationAdminPage = lazy(() =>
  import('@/features/admin/notifications/NotificationAdminPage').then((m) => ({
    default: m.NotificationAdminPage,
  })),
);
const DismantlingQueuePage = lazy(() =>
  import('@/features/dismantling/DismantlingQueuePage').then((m) => ({
    default: m.DismantlingQueuePage,
  })),
);
const RecoveryPage = lazy(() =>
  import('@/features/dismantling/RecoveryPage').then((m) => ({ default: m.RecoveryPage })),
);
const ScrapRegisterPage = lazy(() =>
  import('@/features/dismantling/ScrapRegisterPage').then((m) => ({
    default: m.ScrapRegisterPage,
  })),
);
const CreditNoteWorkspacePage = lazy(() =>
  import('@/features/credit-notes/CreditNoteWorkspacePage').then((m) => ({
    default: m.CreditNoteWorkspacePage,
  })),
);
const CreditNotePrintPage = lazy(() =>
  import('@/features/credit-notes/CreditNotePrintPage').then((m) => ({
    default: m.CreditNotePrintPage,
  })),
);
const AccountsCreditNoteQueuePage = lazy(() =>
  import('@/features/credit-notes/AccountsCreditNoteQueuePage').then((m) => ({
    default: m.AccountsCreditNoteQueuePage,
  })),
);
const RmCnDecisionPage = lazy(() =>
  import('@/features/credit-notes/RmCnDecisionPage').then((m) => ({ default: m.RmCnDecisionPage })),
);
const StoreIssuePage = lazy(() =>
  import('@/features/store-issue/StoreIssuePage').then((m) => ({ default: m.StoreIssuePage })),
);
const StoreIssuePrintPage = lazy(() =>
  import('@/features/store-issue/StoreIssuePrintPage').then((m) => ({
    default: m.StoreIssuePrintPage,
  })),
);
const DispatchQueuePage = lazy(() =>
  import('@/features/dispatch/DispatchQueuePage').then((m) => ({ default: m.DispatchQueuePage })),
);
const AuditExplorerPage = lazy(() =>
  import('@/features/admin/audit/AuditExplorerPage').then((m) => ({
    default: m.AuditExplorerPage,
  })),
);
const UserActivityPage = lazy(() =>
  import('@/features/users/UserActivityPage').then((m) => ({ default: m.UserActivityPage })),
);
const SearchPage = lazy(() =>
  import('@/features/search/SearchPage').then((m) => ({ default: m.SearchPage })),
);
const ClosureCertificatePage = lazy(() =>
  import('@/features/closure/ClosureCertificatePage').then((m) => ({
    default: m.ClosureCertificatePage,
  })),
);
const PartyNotificationPage = lazy(() =>
  import('@/features/party-notifications/PartyNotificationPage').then((m) => ({
    default: m.PartyNotificationPage,
  })),
);
const ResolutionBoardPage = lazy(() =>
  import('@/features/rm-actions/ResolutionBoardPage').then((m) => ({
    default: m.ResolutionBoardPage,
  })),
);
const RmRoutingQueuePage = lazy(() =>
  import('@/features/department-routing/RmRoutingQueuePage').then((m) => ({
    default: m.RmRoutingQueuePage,
  })),
);
// Change plan Phase 7 (AMD-16, AMD-17): RM final actions + A/c Actions slip.
const FinalActionsPage = lazy(() =>
  import('@/features/final-actions/FinalActionsPage').then((m) => ({
    default: m.FinalActionsPage,
  })),
);
// Change plan Phase 8 (AMD-18, AMD-19): Accounts entry per action line + Dispatch Slips.
const AccountsEntryQueuePage = lazy(() =>
  import('@/features/ac-entry/AccountsEntryQueuePage').then((m) => ({
    default: m.AccountsEntryQueuePage,
  })),
);
const AccountsEntryPage = lazy(() =>
  import('@/features/ac-entry/AccountsEntryPage').then((m) => ({
    default: m.AccountsEntryPage,
  })),
);
const DispatchSlipsPage = lazy(() =>
  import('@/features/ac-entry/DispatchSlipsPage').then((m) => ({
    default: m.DispatchSlipsPage,
  })),
);
// Phase P1 20-11-2026 (DEC-61): Admin -> Intermediate Stores.
const IntermediateStoresPage = lazy(() =>
  import('@/features/intermediate-stores/IntermediateStoresPage').then((m) => ({
    default: m.IntermediateStoresPage,
  })),
);
// Change plan Phase 10 (AMD-22): Admin -> Role Journeys.
const RoleJourneysPage = lazy(() =>
  import('@/features/journey/RoleJourneysPage').then((m) => ({ default: m.RoleJourneysPage })),
);
const DepartmentReceivingQueuePage = lazy(() =>
  import('@/features/department-routing/DepartmentReceivingQueuePage').then((m) => ({
    default: m.DepartmentReceivingQueuePage,
  })),
);
// Gap plan G2 (DEC-55): Store Manager issues planned routing to departments.
const OfflineLedgersPage = lazy(() =>
  import('@/features/offline-ledgers/OfflineLedgersPage').then((m) => ({
    default: m.OfflineLedgersPage,
  })),
);
const AcActionSheetPage = lazy(() =>
  import('@/features/ac-action-sheet/AcActionSheetPage').then((m) => ({
    default: m.AcActionSheetPage,
  })),
);
const InvoiceFinderPage = lazy(() =>
  import('@/features/invoice-finder/InvoiceFinderPage').then((m) => ({
    default: m.InvoiceFinderPage,
  })),
);
const MercuryLedgerPage = lazy(() =>
  import('@/features/mercury-ledger/MercuryLedgerPage').then((m) => ({
    default: m.MercuryLedgerPage,
  })),
);
const DepartmentWorkPage = lazy(() =>
  import('@/features/department-work/DepartmentWorkPage').then((m) => ({
    default: m.DepartmentWorkPage,
  })),
);
const ItemVerdictPage = lazy(() =>
  import('@/features/item-verdicts/ItemVerdictPage').then((m) => ({
    default: m.ItemVerdictPage,
  })),
);
const TransferSlipsPage = lazy(() =>
  import('@/features/transfer-slips/TransferSlipsPage').then((m) => ({
    default: m.TransferSlipsPage,
  })),
);
const StoreAcknowledgementPage = lazy(() =>
  import('@/features/transfer-slips/StoreAcknowledgementPage').then((m) => ({
    default: m.StoreAcknowledgementPage,
  })),
);
const TransferSlipDetailPage = lazy(() =>
  import('@/features/transfer-slips/TransferSlipDetailPage').then((m) => ({
    default: m.TransferSlipDetailPage,
  })),
);
const DepartmentIssuePage = lazy(() =>
  import('@/features/department-routing/DepartmentIssuePage').then((m) => ({
    default: m.DepartmentIssuePage,
  })),
);
// DEC-67 (P7): department routing by the Intermediate Store user.
const StoreRoutingQueuePage = lazy(() =>
  import('@/features/department-routing/StoreRoutingQueuePage').then((m) => ({
    default: m.StoreRoutingQueuePage,
  })),
);
const StoreRoutingGsPage = lazy(() =>
  import('@/features/department-routing/StoreRoutingGsPage').then((m) => ({
    default: m.StoreRoutingGsPage,
  })),
);
// DEC-68 (P8): receiving back from departments by the Intermediate Store user.
const StoreReceivingPage = lazy(() =>
  import('@/features/department-routing/StoreReceivingPage').then((m) => ({
    default: m.StoreReceivingPage,
  })),
);
// DEC-69 (P9): analysis by the Intermediate Store user.
const StoreAnalysisQueuePage = lazy(() =>
  import('@/features/store-analysis/StoreAnalysisQueuePage').then((m) => ({
    default: m.StoreAnalysisQueuePage,
  })),
);
const StoreAnalysisGsPage = lazy(() =>
  import('@/features/store-analysis/StoreAnalysisGsPage').then((m) => ({
    default: m.StoreAnalysisGsPage,
  })),
);
// DEC-70 (P10): Management approval + e-approval stamp.
const ManagementApprovalQueuePage = lazy(() =>
  import('@/features/management-approval/ManagementApprovalQueuePage').then((m) => ({
    default: m.ManagementApprovalQueuePage,
  })),
);
const ManagementApprovalGsPage = lazy(() =>
  import('@/features/management-approval/ManagementApprovalGsPage').then((m) => ({
    default: m.ManagementApprovalGsPage,
  })),
);
// DEC-73: E-Commerce Returns.
const EcommerceGateEntryPage = lazy(() =>
  import('@/features/ecommerce-returns/EcommerceGateEntryPage').then((m) => ({
    default: m.EcommerceGateEntryPage,
  })),
);
const EcommerceReturnsPage = lazy(() =>
  import('@/features/ecommerce-returns/EcommerceReturnsPage').then((m) => ({
    default: m.EcommerceReturnsPage,
  })),
);
const EntryCheckPage = lazy(() =>
  import('@/features/ecommerce-returns/EntryCheckPage').then((m) => ({
    default: m.EntryCheckPage,
  })),
);
const EcommerceReturnDetailPage = lazy(() =>
  import('@/features/ecommerce-returns/EcommerceReturnDetailPage').then((m) => ({
    default: m.EcommerceReturnDetailPage,
  })),
);
const TicketQueuePage = lazy(() =>
  import('@/features/ecommerce-returns/TicketQueuePage').then((m) => ({
    default: m.TicketQueuePage,
  })),
);
// DEC-83: Product Registration (QR codes, carton dispatch, registrations).
const QrCodesPage = lazy(() =>
  import('@/features/product-registration/QrCodesPage').then((m) => ({ default: m.QrCodesPage })),
);
const QrBatchPage = lazy(() =>
  import('@/features/product-registration/QrBatchPage').then((m) => ({ default: m.QrBatchPage })),
);
const QrDispatchListPage = lazy(() =>
  import('@/features/product-registration/QrDispatchPage').then((m) => ({
    default: m.QrDispatchListPage,
  })),
);
const QrDispatchNewPage = lazy(() =>
  import('@/features/product-registration/QrDispatchPage').then((m) => ({
    default: m.QrDispatchNewPage,
  })),
);
const QrDispatchDetailPage = lazy(() =>
  import('@/features/product-registration/QrDispatchPage').then((m) => ({
    default: m.QrDispatchDetailPage,
  })),
);
const RegistrationsPage = lazy(() =>
  import('@/features/product-registration/RegistrationsPage').then((m) => ({
    default: m.RegistrationsPage,
  })),
);
// DEC-76: E-Commerce settlement.
const PortalCheckPage = lazy(() =>
  import('@/features/ecommerce-returns/PortalCheckPage').then((m) => ({
    default: m.PortalCheckPage,
  })),
);
const EcomGoodsPage = lazy(() =>
  import('@/features/ecommerce-returns/EcomGoodsPage').then((m) => ({
    default: m.EcomGoodsPage,
  })),
);
const EcomGoodsDayPage = lazy(() =>
  import('@/features/ecommerce-returns/EcomGoodsDayPage').then((m) => ({
    default: m.EcomGoodsDayPage,
  })),
);
// DEC-121: RI goods ledger with the vendor goods, and the Accounts reconciliation.
const EcomLedgerPage = lazy(() =>
  import('@/features/ecommerce-returns/EcomLedgerPage').then((m) => ({
    default: m.EcomLedgerPage,
  })),
);
const EcomReconciliationPage = lazy(() =>
  import('@/features/ecommerce-returns/EcomReconciliationPage').then((m) => ({
    default: m.EcomReconciliationPage,
  })),
);
const EcomReconciliationDayPage = lazy(() =>
  import('@/features/ecommerce-returns/EcomReconciliationPage').then((m) => ({
    default: m.EcomReconciliationDayPage,
  })),
);
const MarketplaceImportPage = lazy(() =>
  import('@/features/cn-reconciliation/MarketplaceImportPage').then((m) => ({
    default: m.MarketplaceImportPage,
  })),
);
const CnOverviewPage = lazy(() =>
  import('@/features/cn-reconciliation/CnOverviewPage').then((m) => ({
    default: m.CnOverviewPage,
  })),
);
const CnReviewListPage = lazy(() =>
  import('@/features/cn-reconciliation/CnReviewListPage').then((m) => ({
    default: m.CnReviewListPage,
  })),
);
const CnReviewSheetPage = lazy(() =>
  import('@/features/cn-reconciliation/CnReviewSheetPage').then((m) => ({
    default: m.CnReviewSheetPage,
  })),
);
const RefundPreparationPage = lazy(() =>
  import('@/features/cn-reconciliation/RefundPreparationPage').then((m) => ({
    default: m.RefundPreparationPage,
  })),
);
const MatchProductsPage = lazy(() =>
  import('@/features/cn-reconciliation/MatchProductsPage').then((m) => ({
    default: m.MatchProductsPage,
  })),
);
const CnListPage = lazy(() =>
  import('@/features/cn-reconciliation/CnListPage').then((m) => ({ default: m.CnListPage })),
);
const EcomRefundCnsPage = lazy(() =>
  import('@/features/ecommerce-returns/EcomRefundCnsPage').then((m) => ({
    default: m.EcomRefundCnsPage,
  })),
);
const DepartmentIssueNotePrintPage = lazy(() =>
  import('@/features/department-routing/DepartmentIssueNotePrintPage').then((m) => ({
    default: m.DepartmentIssueNotePrintPage,
  })),
);

/** GS screens need a signed-in user (all business data flows through the authenticated API). */
function RequireAuth({ children, onSignIn }: { children: ReactNode; onSignIn: () => void }) {
  const { status, error } = useAuth();
  if (status === 'loading') return <LoadingState />;
  if (status === 'error') {
    return <ErrorState error={{ message: error ?? 'Your session could not be loaded.' }} />;
  }
  if (status === 'signed-out') {
    return (
      <EmptyState
        title="Sign in required"
        hint="Sign in to work with goods slips."
        action={
          <Button type="button" variant="primary" onClick={onSignIn}>
            Sign In
          </Button>
        }
      />
    );
  }
  return <>{children}</>;
}

/** Props of the route switch: the Shell values the screens need (same names as in Shell). */
export interface AppRoutesProps {
  activeTab: NavTab;
  second: string | undefined;
  third: string | undefined;
  segments: string[];
  hashQuery: URLSearchParams;
  navigate: (path: string) => void;
  setActiveTab: (tab: NavTab) => void;
  can: ReturnType<typeof useAuth>['can'];
  me: ReturnType<typeof useAuth>['me'];
  isSuperAdmin: boolean;
  isCoordinatorOrAdmin: boolean;
  isSpmOrAdmin: boolean;
  isAdminOrRm: boolean;
  openNotification: (n: AppNotification) => boolean;
  journey: MyJourney | null;
  journeyQuery: { data: { at: number } | null };
}

/** The hash-route switch (moved verbatim from App.tsx, DEC-79 Phase 3). */
export function AppRoutes({
  activeTab,
  second,
  third,
  segments,
  hashQuery,
  navigate,
  setActiveTab,
  can,
  me,
  isSuperAdmin,
  isCoordinatorOrAdmin,
  isSpmOrAdmin,
  isAdminOrRm,
  openNotification,
  journey,
  journeyQuery,
}: AppRoutesProps) {
  return (
    <Suspense fallback={<LoadingState label="Loading view..." />}>
      {activeTab === 'dashboard' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {me ? <DashboardPage userId={me.profile.id} /> : <LoadingState />}
        </RequireAuth>
      )}
      {activeTab === 'reports' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {second && third === 'print' ? (
            <ReportPrintPage
              code={second}
              query={hashQuery}
              onBack={() => {
                const qs = hashQuery.toString();
                navigate(`/reports/${second}${qs ? `?${qs}` : ''}`);
              }}
            />
          ) : second ? (
            <ReportViewerPage code={second} query={hashQuery} navigate={navigate} />
          ) : (
            <ReportsCataloguePage
              onOpen={(code) => {
                navigate(`/reports/${code}`);
              }}
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'report-columns' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <ReportColumnDefaultsEditor />
        </RequireAuth>
      )}
      {activeTab === 'notifications' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {me ? (
            <NotificationCentrePage
              userId={me.profile.id}
              onOpen={openNotification}
              onPreferences={() => {
                navigate('/notification-preferences');
              }}
            />
          ) : null}
        </RequireAuth>
      )}
      {activeTab === 'notification-preferences' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <NotificationPreferencesPage />
        </RequireAuth>
      )}
      {activeTab === 'notification-admin' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <NotificationAdminPage />
        </RequireAuth>
      )}
      {activeTab === 'dashboard-config' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <DashboardLayoutEditor />
        </RequireAuth>
      )}
      {activeTab === 'mywork' && (
        <MyWorkView
          stepFilter={hashQuery.get('step')}
          journeyCode={hashQuery.get('journey')}
          journey={journey}
          journeyFetchedAt={journeyQuery.data?.at ?? 0}
          onNavigate={navigate}
          onOpenAudit={() => {
            navigate('/container-audit');
          }}
        />
      )}
      {activeTab === 'gs-new' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <NewGoodsSlipPage
            // DEC-73: E-Commerce opens its own gate form; hidden without the permission.
            onEcommerce={
              can('ecommerce_returns', 'create') || isSuperAdmin
                ? () => {
                    navigate('/ecom-returns/new');
                  }
                : null
            }
            onOpenTag={(id) => {
              navigate(`/gs/${id}/tag`);
            }}
            onOpenGs={(id) => {
              navigate(`/gs/${id}`);
            }}
          />
        </RequireAuth>
      )}
      {activeTab === 'gs' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {second && third === 'handover' ? (
            <HandoverPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              onOpenTransfer={(id) => {
                navigate(`/custody/transfers/${id}`);
              }}
            />
          ) : second && third === 'inspection' ? (
            <InspectionPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
            />
          ) : second && third === 'rm-actions' ? (
            <RmSegregationPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              onOpenSlip={() => {
                navigate(`/gs/${second}/replacement-slip`);
              }}
            />
          ) : second && third === 'final-actions' ? (
            <FinalActionsPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
            />
          ) : second && third === 'resolution-board' ? (
            <ResolutionBoardPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              onRevise={() => {
                navigate(`/gs/${second}/rm-actions`);
              }}
              onOpenCnDecision={() => {
                navigate(`/gs/${second}/cn-decision`);
              }}
            />
          ) : second && third === 'cn-decision' ? (
            <RmCnDecisionPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              onSubmitted={() => {
                navigate(`/gs/${second}/resolution-board`);
              }}
            />
          ) : second && third === 'party-notification' ? (
            <PartyNotificationPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
            />
          ) : second && third === 'closure-certificate' ? (
            <ClosureCertificatePage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
            />
          ) : second && third === 'replacement-slip' ? (
            <ReplacementSlipPrintPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
            />
          ) : second && third === 'rm-review' ? (
            <RmReviewPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              onOpenTransfer={(trfId) => {
                navigate(`/custody/transfers/${trfId}/note`);
              }}
            />
          ) : second && third === 'verdicts' ? (
            // DEC-92: RI's Allowed / Not Allowed before the transfer slips.
            can('item_verdicts', 'view') || isSuperAdmin ? (
              <ItemVerdictPage
                gsId={second}
                onBack={() => {
                  navigate(
                    can('transfer_slips', 'create') || isSuperAdmin
                      ? '/transfer-slips'
                      : `/gs/${second}`,
                  );
                }}
              />
            ) : (
              <EmptyState
                title="Access Restricted"
                hint="You do not have permission to view Allowed / Not Allowed."
              />
            )
          ) : second && third === 'itemization' ? (
            <ItemizationPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              {...(can('transfer_slips', 'view') || isSuperAdmin
                ? {
                    onOpenSlip: (id: string) => {
                      navigate(`/transfer-slips/${id}`);
                    },
                  }
                : {})}
            />
          ) : second && third === 'unboxing' ? (
            <UnboxingPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
              onOpenGs={(id) => {
                navigate(`/gs/${id}`);
              }}
              onNext={(id) => {
                navigate(`/gs/${id}/itemization`);
              }}
            />
          ) : second && third === 'tag' ? (
            <GsTagPrintPage
              gsId={second}
              onBack={() => {
                navigate(`/gs/${second}`);
              }}
            />
          ) : second ? (
            <GoodsSlipDetailPage
              gsId={second}
              onBack={() => {
                navigate('/gs');
              }}
              onOpenTag={(id) => {
                navigate(`/gs/${id}/tag`);
              }}
              onOpenUnboxing={(id) => {
                navigate(`/gs/${id}/unboxing`);
              }}
              onOpenItemization={(id) => {
                navigate(`/gs/${id}/itemization`);
              }}
              onOpenInspection={(id) => {
                navigate(`/gs/${id}/inspection`);
              }}
              onOpenRmActions={(id) => {
                navigate(`/gs/${id}/rm-actions`);
              }}
              onOpenRmReview={(id) => {
                navigate(`/gs/${id}/rm-review`);
              }}
              onOpenFinalActions={(id) => {
                navigate(`/gs/${id}/final-actions`);
              }}
              onOpenReplacementSlip={(id) => {
                navigate(`/gs/${id}/replacement-slip`);
              }}
              onOpenResolutionBoard={(id) => {
                navigate(`/gs/${id}/resolution-board`);
              }}
              onOpenCnDecision={(id) => {
                navigate(`/gs/${id}/cn-decision`);
              }}
              onOpenHandover={(id) => {
                navigate(`/gs/${id}/handover`);
              }}
              onOpenPartyNotification={(id) => {
                navigate(`/gs/${id}/party-notification`);
              }}
              onOpenClosureCertificate={(id) => {
                navigate(`/gs/${id}/closure-certificate`);
              }}
              onNavigate={navigate}
            />
          ) : (
            <GoodsSlipListPage
              key={window.location.hash}
              initialStatuses={hashQuery.getAll('status')}
              initialDateFrom={hashQuery.get('date_from')}
              initialDateTo={hashQuery.get('date_to')}
              initialFlags={hashQuery.getAll('flag')}
              onClearFilters={() => {
                navigate('/gs');
              }}
              canCreate={can('goods_slips', 'create')}
              onOpen={(id) => {
                navigate(`/gs/${id}`);
              }}
              onNew={() => {
                setActiveTab('gs-new');
              }}
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'accounts' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <DocumentQueuePage
            onOpenGs={(id) => {
              navigate(`/gs/${id}`);
            }}
          />
        </RequireAuth>
      )}
      {activeTab === 'credit-notes' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {second && third === 'print' ? (
            <CreditNotePrintPage
              cnId={second}
              onBack={() => {
                navigate(`/credit-notes/${second}`);
              }}
            />
          ) : second ? (
            <CreditNoteWorkspacePage
              cnId={second}
              onBack={() => {
                navigate('/credit-notes');
              }}
              onOpenPrint={() => {
                navigate(`/credit-notes/${second}/print`);
              }}
            />
          ) : (
            <AccountsCreditNoteQueuePage
              onOpenCn={(id) => {
                navigate(`/credit-notes/${id}`);
              }}
              onOpenGs={(id) => {
                navigate(`/gs/${id}`);
              }}
              onOpenCnDecision={(id) => {
                navigate(`/gs/${id}/cn-decision`);
              }}
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'approvals' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <ApprovalsPage
            onOpenItemization={(id) => {
              navigate(`/gs/${id}/itemization`);
            }}
          />
        </RequireAuth>
      )}
      {activeTab === 'container-audit' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <DailyAuditPage />
        </RequireAuth>
      )}
      {activeTab === 'pendencies' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          <PendencyRegisterPage
            onOpenGs={(id) => {
              navigate(`/gs/${id}`);
            }}
          />
        </RequireAuth>
      )}
      {activeTab === 'custody' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {second === 'transfers' && third && segments[3] === 'note' ? (
            <TransferNotePrintPage
              transferId={third}
              onBack={() => {
                navigate(`/custody/transfers/${third}`);
              }}
            />
          ) : second === 'transfers' && third ? (
            <TransferDetailPage
              transferId={third}
              onBack={() => {
                navigate('/custody');
              }}
              onOpenTransfer={(id) => {
                navigate(`/custody/transfers/${id}`);
              }}
              onOpenNote={(id) => {
                navigate(`/custody/transfers/${id}/note`);
              }}
              onOpenGs={(id) => {
                navigate(`/gs/${id}`);
              }}
            />
          ) : (
            <TransfersPage
              key={window.location.hash}
              initialStatus={hashQuery.get('status') ?? ''}
              tab={second === 'store' ? 'store' : 'transfers'}
              onTab={(t) => {
                navigate(t === 'store' ? '/custody/store' : '/custody');
              }}
              onOpen={(id) => {
                navigate(`/custody/transfers/${id}`);
              }}
              onOpenGs={(id) => {
                navigate(`/gs/${id}`);
              }}
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'servicing' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('servicing', 'view') || isSuperAdmin ? (
            second === 'allot' ? (
              <AllotBatchPage
                currentUserName={me?.profile.full_name ?? 'Coordinator'}
                onBack={() => {
                  navigate('/servicing');
                }}
                onCreated={() => {
                  navigate('/servicing');
                }}
              />
            ) : second === 'batches' && third && segments[3] === 'receive' ? (
              <ReceiveBatchPage
                batchId={third}
                onBack={() => {
                  navigate('/servicing');
                }}
                onCompleted={() => {
                  navigate('/servicing');
                }}
              />
            ) : (
              <TechnicianBoardPage
                canAllot={isCoordinatorOrAdmin}
                onAllot={() => {
                  navigate('/servicing/allot');
                }}
                onReceive={(id) => {
                  navigate(`/servicing/batches/${id}/receive`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Servicing Workshop."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'batteries' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('inventory', 'view') || isSuperAdmin ? (
            <BatteryStockPage canManage={isSpmOrAdmin} canApprove={isAdminOrRm} />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Battery Inventory."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'inventory' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('inventory', 'view') || isSuperAdmin ? (
            <InventoryPage
              tab={toInventoryTab(second)}
              onTab={(t) => {
                navigate(`/inventory/${t}`);
              }}
              onOpenTransfer={(id) => {
                navigate(`/custody/transfers/${id}`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Inventory."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'dismantling' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('dismantling', 'view') || isSuperAdmin ? (
            second === 'batches' && third && segments[3] === 'recover' ? (
              <RecoveryPage
                batchId={third}
                onBack={() => {
                  navigate('/dismantling');
                }}
                onCompleted={() => {
                  navigate('/dismantling');
                }}
              />
            ) : (
              <DismantlingQueuePage
                onRecover={(id) => {
                  navigate(`/dismantling/batches/${id}/recover`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Dismantling."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'scrap' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('dismantling', 'view') || isSuperAdmin ? (
            <ScrapRegisterPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Scrap Register."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'store-issues' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('inventory', 'view') || can('custody', 'view') || isSuperAdmin ? (
            second && third === 'print' ? (
              <StoreIssuePrintPage
                issueId={second}
                onBack={() => {
                  navigate('/store-issues');
                }}
              />
            ) : (
              <StoreIssuePage
                onPrint={(id: string) => {
                  navigate(`/store-issues/${id}/print`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Store Issues."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'dispatch' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('dispatch', 'view') || isSuperAdmin ? (
            <DispatchQueuePage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Dispatch Queue."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'department-routing' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('department_routing', 'view') || isSuperAdmin ? (
            second && third === 'print' ? (
              <DepartmentIssueNotePrintPage
                routingId={second}
                onBack={() => {
                  // DEC-67: back to where the DIN was opened (store routing or RM queue).
                  if (window.history.length > 1) window.history.back();
                  else navigate('/department-routing');
                }}
              />
            ) : second === 'receiving' ? (
              <DepartmentReceivingQueuePage
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
                onOpenPrint={(id: string) => {
                  navigate(`/department-routing/${id}/print`);
                }}
              />
            ) : (
              <RmRoutingQueuePage
                canPlan={can('department_routing', 'create') || isSuperAdmin}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
                onOpenFinalActions={(id: string) => {
                  navigate(`/gs/${id}/final-actions`);
                }}
                onOpenPrint={(id: string) => {
                  navigate(`/department-routing/${id}/print`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Department Routing."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'transfer-slips' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('transfer_slips', 'view') || isSuperAdmin ? (
            second === 'acknowledge' ? (
              // DEC-66: the Intermediate Store's list of slips to acknowledge.
              <StoreAcknowledgementPage
                onOpenSlip={(id: string) => {
                  navigate(`/transfer-slips/${id}`);
                }}
              />
            ) : second ? (
              <TransferSlipDetailPage
                slipId={second}
                {...(can('transfer_slips', 'create') || isSuperAdmin
                  ? {}
                  : { backLabel: 'Acknowledge Transfer Slips' })}
                onBack={() => {
                  navigate(
                    can('transfer_slips', 'create') || isSuperAdmin
                      ? '/transfer-slips'
                      : '/transfer-slips/acknowledge',
                  );
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
              />
            ) : (
              <TransferSlipsPage
                canGenerate={can('transfer_slips', 'create') || isSuperAdmin}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
                {...(can('item_verdicts', 'view') || isSuperAdmin
                  ? {
                      onOpenVerdict: (id: string) => {
                        navigate(`/gs/${id}/verdicts`);
                      },
                    }
                  : {})}
                onOpenSlip={(id: string) => {
                  navigate(`/transfer-slips/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Transfer Slips."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'store-routing' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('store_routing', 'view') || isSuperAdmin ? (
            second ? (
              // DEC-67: one goods slip; the store routes its own lines (saving = issue).
              <StoreRoutingGsPage
                key={second}
                gsId={second}
                onBack={() => {
                  navigate('/store-routing');
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
                onOpenPrint={(id: string) => {
                  navigate(`/department-routing/${id}/print`);
                }}
                {...(can('store_routing', 'edit') || isSuperAdmin
                  ? {
                      onReceive: (id: string) => {
                        navigate(`/store-receiving/${id}`);
                      },
                    }
                  : {})}
              />
            ) : (
              <StoreRoutingQueuePage
                onOpenGs={(id: string) => {
                  navigate(`/store-routing/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Department Routing."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'offline-ledgers' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('offline_ledgers', 'view') || isSuperAdmin ? (
            // DEC-92 P5: received / fresh / repaired / not repaired / wastage / mercury.
            <OfflineLedgersPage
              onOpenGs={(id: string) => {
                navigate(`/gs/${id}`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Ledgers."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ac-action-sheet' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ac_action_sheet', 'view') || isSuperAdmin ? (
            // DEC-92 P6: per goods slip and item - received / sending new / CN / sending repaired.
            <AcActionSheetPage
              key={second ?? 'list'}
              {...(second ? { gsId: second } : {})}
              canExport={can('ac_action_sheet', 'export') || isSuperAdmin}
              onOpenGs={(id: string) => {
                navigate(`/gs/${id}`);
              }}
              onOpenSheet={(id: string) => {
                navigate(`/ac-action-sheet/${id}`);
              }}
              onBack={() => {
                navigate('/ac-action-sheet');
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Accounts Action Sheet."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'invoice-finder' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('invoice_finder', 'view') || isSuperAdmin ? (
            // DEC-93: party -> invoice lines -> credit-note qty x original rate (calculation only).
            <InvoiceFinderPage
              canImport={can('invoice_finder', 'create') || isSuperAdmin}
              canEditGst={can('invoice_finder', 'edit') || isSuperAdmin}
              canSheet={can('invoice_finder', 'edit') || isSuperAdmin}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to use the Party Invoice Finder."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'mercury-ledger' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('mercury_ledger', 'view') || isSuperAdmin ? (
            // DEC-92 P4: pending pieces per item type, batches, grams.
            <MercuryLedgerPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Mercury Ledger."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'department-work' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('department_work', 'view') || isSuperAdmin ? (
            // DEC-92: Technician / Production acknowledge and report their work.
            <DepartmentWorkPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Department Work."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'store-receiving' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('store_routing', 'view') || isSuperAdmin ? (
            // DEC-68: the store receives its DINs back (one GS when opened from My Work).
            <StoreReceivingPage
              key={second ?? 'all'}
              {...(second ? { gsId: second } : {})}
              onShowAll={() => {
                navigate('/store-receiving');
              }}
              onOpenGs={(id: string) => {
                navigate(`/store-routing/${id}`);
              }}
              onOpenPrint={(id: string) => {
                navigate(`/department-routing/${id}/print`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Receive from Departments."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-returns' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {second === 'new' ? (
            can('ecommerce_returns', 'create') || isSuperAdmin ? (
              <EcommerceGateEntryPage
                onOffline={
                  can('goods_slips', 'create') || isSuperAdmin
                    ? () => {
                        navigate('/gs/new');
                      }
                    : undefined
                }
                onOpen={(id: string) => {
                  navigate(`/ecom-returns/${id}`);
                }}
              />
            ) : (
              <EmptyState
                title="Access Restricted"
                hint="You do not have permission to record E-Commerce Returns."
              />
            )
          ) : second === 'check' ? (
            can('ecommerce_entry_check', 'view') || isSuperAdmin ? (
              <EntryCheckPage
                onOpen={(id: string) => {
                  navigate(`/ecom-returns/${id}`);
                }}
                onBack={() => {
                  navigate('/ecom-returns');
                }}
              />
            ) : (
              <EmptyState
                title="Access Restricted"
                hint="Only the Admin can check the gate entries."
              />
            )
          ) : can('ecommerce_returns', 'view') || isSuperAdmin ? (
            second ? (
              <EcommerceReturnDetailPage
                key={second}
                returnId={second}
                canCreate={can('ecommerce_returns', 'create') || isSuperAdmin}
                canVoid={can('ecommerce_returns', 'delete') || isSuperAdmin}
                canCorrect={can('ecommerce_entry_correct', 'edit') || isSuperAdmin}
                onBack={() => {
                  navigate('/ecom-returns');
                }}
              />
            ) : (
              <EcommerceReturnsPage
                onOpen={(id: string) => {
                  navigate(`/ecom-returns/${id}`);
                }}
                onNew={
                  can('ecommerce_returns', 'create') || isSuperAdmin
                    ? () => {
                        navigate('/ecom-returns/new');
                      }
                    : undefined
                }
                onCheck={
                  can('ecommerce_entry_check', 'view') || isSuperAdmin
                    ? () => {
                        navigate('/ecom-returns/check');
                      }
                    : undefined
                }
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view E-Commerce Returns."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-tickets' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ecommerce_tickets', 'view') || isSuperAdmin ? (
            <TicketQueuePage
              canEdit={can('ecommerce_tickets', 'edit') || isSuperAdmin}
              onOpen={(id: string) => {
                navigate(`/ecom-returns/${id}`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Platform Tickets."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-portal-check' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ecommerce_tickets', 'view') || isSuperAdmin ? (
            <PortalCheckPage
              canEdit={can('ecommerce_tickets', 'edit') || isSuperAdmin}
              onOpen={(id: string) => {
                navigate(`/ecom-returns/${id}`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Portal Check."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-handover' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ecommerce_handover', 'view') || isSuperAdmin ? (
            // DEC-121: the goods of one date, from the quality to the Main Store.
            second ? (
              <EcomGoodsDayPage
                key={second}
                date={second}
                onBack={() => {
                  navigate('/ecom-handover');
                }}
                {...(can('ecommerce_returns', 'view') || isSuperAdmin
                  ? {
                      onOpenReturn: (id: string) => {
                        navigate(`/ecom-returns/${id}`);
                      },
                    }
                  : {})}
                {...(can('ecommerce_ri', 'view') || isSuperAdmin
                  ? {
                      onOpenLedger: () => {
                        navigate('/ecom-ledger');
                      },
                    }
                  : {})}
                {...(can('ecommerce_reconciliation', 'view') || isSuperAdmin
                  ? {
                      onOpenReconciliation: () => {
                        navigate(`/ecom-reconciliation/${second}`);
                      },
                    }
                  : {})}
              />
            ) : (
              <EcomGoodsPage
                onOpen={(date: string) => {
                  navigate(`/ecom-handover/${date}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the E-Commerce Goods."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-ledger' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ecommerce_ri', 'view') || isSuperAdmin ? (
            <EcomLedgerPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the E-Commerce Goods Ledger."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-reconciliation' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ecommerce_reconciliation', 'view') || isSuperAdmin ? (
            second ? (
              <EcomReconciliationDayPage
                key={second}
                date={second}
                onBack={() => {
                  navigate('/ecom-reconciliation');
                }}
                {...(can('ecommerce_returns', 'view') || isSuperAdmin
                  ? {
                      onOpenReturn: (id: string) => {
                        navigate(`/ecom-returns/${id}`);
                      },
                    }
                  : {})}
              />
            ) : (
              <EcomReconciliationPage
                onOpen={(date: string) => {
                  navigate(`/ecom-reconciliation/${date}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Online Returns Reconciliation."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'marketplace-import' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('marketplace_import', 'view') || isSuperAdmin ? (
            <MarketplaceImportPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the marketplace imports."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'cn-review' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ac_entry', 'edit') || can('cn_overview', 'view') || isSuperAdmin ? (
            second ? (
              <CnReviewSheetPage
                key={second}
                gsId={second}
                onBack={() => {
                  navigate('/cn-review');
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
                onOpenAccountsEntry={(id: string) => {
                  navigate(`/accounts-entry/${id}`);
                }}
              />
            ) : (
              <CnReviewListPage
                onOpen={(id: string) => {
                  navigate(`/cn-review/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the CN Review."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'cn-overview' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('cn_overview', 'view') || isSuperAdmin ? (
            <CnOverviewPage
              onOpen={(row) => {
                if (row.channel === 'ECOMMERCE') navigate(`/ecom-refund-cns/${row.ref_id}`);
                else if (row.cn_status === 'NOT_REQUIRED')
                  navigate(`/accounts-entry/${row.ref_id}`);
                else navigate(`/cn-review/${row.ref_id}`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Credit Note overview."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'ecom-refund-cns' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {(second === 'list'
            ? can('ecommerce_accounts', 'edit')
            : second && second !== 'products'
              ? can('ecommerce_accounts', 'edit') || can('cn_overview', 'view')
              : can('ecommerce_accounts', 'view')) || isSuperAdmin ? (
            second === 'products' ? (
              <MatchProductsPage
                onBack={() => {
                  navigate('/ecom-refund-cns');
                }}
              />
            ) : second === 'list' ? (
              <CnListPage
                onBack={() => {
                  navigate('/ecom-refund-cns');
                }}
                onOpen={(id: string) => {
                  navigate(`/ecom-refund-cns/${id}`);
                }}
              />
            ) : second ? (
              <RefundPreparationPage
                key={second}
                returnId={second}
                onBack={() => {
                  navigate('/ecom-refund-cns');
                }}
                onOpenReturn={(id: string) => {
                  navigate(`/ecom-returns/${id}`);
                }}
              />
            ) : (
              <EcomRefundCnsPage
                onOpen={(id: string) => {
                  navigate(`/ecom-refund-cns/${id}`);
                }}
                onMatchProducts={() => {
                  navigate('/ecom-refund-cns/products');
                }}
                onList={
                  can('ecommerce_accounts', 'edit') || isSuperAdmin
                    ? () => {
                        navigate('/ecom-refund-cns/list');
                      }
                    : undefined
                }
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the E-Commerce Refund CNs."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'qr-codes' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('qr_codes', 'view') || isSuperAdmin ? (
            second && !['batches', 'pack-sizes', 'lookup'].includes(second) ? (
              <QrBatchPage
                key={second}
                batchId={second}
                canCreate={can('qr_codes', 'create') || isSuperAdmin}
                onBack={() => {
                  navigate('/qr-codes');
                }}
              />
            ) : (
              <QrCodesPage
                view={(second as 'batches' | 'pack-sizes' | 'lookup' | undefined) ?? 'batches'}
                canCreate={can('qr_codes', 'create') || isSuperAdmin}
                canConfigure={can('qr_codes', 'configure') || isSuperAdmin}
                onView={(v) => {
                  navigate(v === 'batches' ? '/qr-codes' : `/qr-codes/${v}`);
                }}
                onOpenBatch={(id: string) => {
                  navigate(`/qr-codes/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view QR codes."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'qr-dispatch' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('qr_dispatch', 'view') || isSuperAdmin ? (
            second === 'new' && (can('qr_dispatch', 'create') || isSuperAdmin) ? (
              <QrDispatchNewPage
                onBack={() => {
                  navigate('/qr-dispatch');
                }}
                onCreated={(id: string) => {
                  navigate(`/qr-dispatch/${id}`);
                }}
              />
            ) : second && second !== 'new' ? (
              <QrDispatchDetailPage
                key={second}
                dispatchId={second}
                canCreate={can('qr_dispatch', 'create') || isSuperAdmin}
                onBack={() => {
                  navigate('/qr-dispatch');
                }}
              />
            ) : (
              <QrDispatchListPage
                canCreate={can('qr_dispatch', 'create') || isSuperAdmin}
                onNew={() => {
                  navigate('/qr-dispatch/new');
                }}
                onOpen={(id: string) => {
                  navigate(`/qr-dispatch/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view carton dispatches."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'product-registrations' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('product_registrations', 'view') || isSuperAdmin ? (
            <RegistrationsPage canExport={can('product_registrations', 'export') || isSuperAdmin} />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view product registrations."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'management-approval' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('management_approval', 'view') || isSuperAdmin ? (
            second ? (
              // DEC-70: one goods slip; Management changes decisions and approves.
              <ManagementApprovalGsPage
                key={second}
                gsId={second}
                onBack={() => {
                  navigate('/management-approval');
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
              />
            ) : (
              <ManagementApprovalQueuePage
                onOpenGs={(id: string) => {
                  navigate(`/management-approval/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Management Approval."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'store-analysis' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('store_analysis', 'view') || isSuperAdmin ? (
            second ? (
              // DEC-69: one goods slip; the store decides per item + condition.
              <StoreAnalysisGsPage
                key={second}
                gsId={second}
                onBack={() => {
                  navigate('/store-analysis');
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
              />
            ) : (
              <StoreAnalysisQueuePage
                onOpenGs={(id: string) => {
                  navigate(`/store-analysis/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Analysis."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'department-issue' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('department_routing', 'view') || isSuperAdmin ? (
            <DepartmentIssuePage
              canIssue={can('department_routing', 'approve') || isSuperAdmin}
              onOpenGs={(id: string) => {
                navigate(`/gs/${id}`);
              }}
              onOpenPrint={(id: string) => {
                navigate(`/department-routing/${id}/print`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Department Issue."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'department-receiving' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('department_routing', 'view') || isSuperAdmin ? (
            <DepartmentReceivingQueuePage
              onOpenGs={(id: string) => {
                navigate(`/gs/${id}`);
              }}
              onOpenPrint={(id: string) => {
                navigate(`/department-routing/${id}/print`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Department Receiving."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'accounts-entry' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('ac_entry', 'view') || isSuperAdmin ? (
            second ? (
              <AccountsEntryPage
                gsId={second}
                onBack={() => {
                  navigate('/accounts-entry');
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
                onOpenPartyNotification={(id: string) => {
                  navigate(`/gs/${id}/party-notification`);
                }}
                onOpenCnReview={
                  can('ac_entry', 'edit') || can('cn_overview', 'view') || isSuperAdmin
                    ? (id: string) => {
                        navigate(`/cn-review/${id}`);
                      }
                    : undefined
                }
              />
            ) : (
              <AccountsEntryQueuePage
                onOpen={(id: string) => {
                  navigate(`/accounts-entry/${id}`);
                }}
                onOpenGs={(id: string) => {
                  navigate(`/gs/${id}`);
                }}
              />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Accounts entry."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'dispatch-slips' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('dispatch', 'view') || isSuperAdmin ? (
            <DispatchSlipsPage
              onOpenGs={(id: string) => {
                navigate(`/gs/${id}`);
              }}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Dispatch Slips."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'users' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('users', 'view') || isSuperAdmin ? (
            second && third === 'activity' ? (
              <UserActivityPage
                userId={second}
                onBack={() => {
                  navigate('/users');
                }}
              />
            ) : (
              <UsersView />
            )
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view User Management."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'search' && (
        <SearchPage initialQuery={hashQuery.get('q') ?? ''} onNavigate={navigate} />
      )}
      {activeTab === 'audit' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('audit', 'view') || isSuperAdmin ? (
            <AuditExplorerPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Audit Explorer."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'permissions' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('roles', 'view') || isSuperAdmin ? (
            <PermissionMatrixView />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Permission Matrix."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'forms' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <FormBuilder />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Form Builder."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'workflow' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <WorkflowDesigner />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Workflow Designer."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'masters' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('masters', 'view') || isSuperAdmin ? (
            <MastersView />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Master Data Management."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'options' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <OptionSetsManager />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Option Sets."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'field-profiles' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <ItemFieldProfilesPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Item Field Profiles."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'outcome-heads' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <OutcomeHeadsPage canConfigure={can('config', 'configure') || isSuperAdmin} />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Received-Back Heads."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'department-reasons' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            // DEC-92: why goods go to a department (Technician / Production reasons).
            <DepartmentReasonsPage canConfigure={can('config', 'configure') || isSuperAdmin} />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Department Reasons."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'verdict-rules' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            // DEC-95: automatic Allowed / Not Allowed for the Intermediate Store RI.
            <VerdictRulesPage canConfigure={can('config', 'configure') || isSuperAdmin} />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Verdict Rules."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'invoice-credit-notes' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            // DEC-97: credit notes from Party Invoice Finder calculation sheets (value changes).
            <InvoiceCreditNotesPage />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view the Calculation Sheet CNs."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'numbering' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <NumberSeriesManager />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Number Series."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'settings' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <SystemSettingsManager />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view System Settings."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'templates' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <PrintTemplatesManager />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Print Templates."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'history' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <ConfigHistoryViewer />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Config History."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'role-journeys' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <RoleJourneysPage canEdit={can('config', 'configure') || isSuperAdmin} />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Role Journeys."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'intermediate-stores' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('intermediate_stores', 'view') || isSuperAdmin ? (
            <IntermediateStoresPage
              canCreate={can('intermediate_stores', 'create') || isSuperAdmin}
              canEdit={can('intermediate_stores', 'edit') || isSuperAdmin}
              canConfigure={can('intermediate_stores', 'configure') || isSuperAdmin}
            />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view Intermediate Stores."
            />
          )}
        </RequireAuth>
      )}
      {activeTab === 'guards' && (
        <RequireAuth
          onSignIn={() => {
            setActiveTab('login');
          }}
        >
          {can('config', 'view') || isSuperAdmin ? (
            <SystemGuardsViewer />
          ) : (
            <EmptyState
              title="Access Restricted"
              hint="You do not have permission to view System Guards."
            />
          )}
        </RequireAuth>
      )}
    </Suspense>
  );
}
