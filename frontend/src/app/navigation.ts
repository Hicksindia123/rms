/** Top-level hash routes (tab ids) of the portal shell (moved from App.tsx, DEC-79 Phase 3). */
export type NavTab =
  | 'login'
  | 'gs'
  | 'gs-new'
  | 'mywork'
  | 'dashboard'
  | 'dashboard-config'
  | 'notifications'
  | 'notification-preferences'
  | 'notification-admin'
  | 'reports'
  | 'report-columns'
  | 'accounts'
  | 'credit-notes'
  | 'approvals'
  | 'container-audit'
  | 'pendencies'
  | 'custody'
  | 'users'
  | 'permissions'
  | 'forms'
  | 'workflow'
  | 'masters'
  | 'options'
  | 'field-profiles'
  | 'outcome-heads'
  | 'department-reasons'
  | 'verdict-rules'
  | 'invoice-credit-notes'
  | 'numbering'
  | 'settings'
  | 'templates'
  | 'history'
  | 'servicing'
  | 'batteries'
  | 'inventory'
  | 'dismantling'
  | 'scrap'
  | 'store-issues'
  | 'dispatch'
  | 'department-routing'
  | 'department-issue'
  | 'store-routing'
  | 'store-receiving'
  | 'department-work'
  | 'mercury-ledger'
  | 'offline-ledgers'
  | 'ac-action-sheet'
  | 'invoice-finder'
  | 'store-analysis'
  | 'management-approval'
  | 'ecom-returns'
  | 'ecom-tickets'
  | 'ecom-portal-check'
  | 'ecom-handover'
  | 'ecom-ledger'
  | 'ecom-reconciliation'
  | 'ecom-refund-cns'
  | 'marketplace-import'
  | 'cn-review'
  | 'cn-overview'
  | 'qr-codes'
  | 'qr-dispatch'
  | 'product-registrations'
  | 'transfer-slips'
  | 'department-receiving'
  | 'accounts-entry'
  | 'dispatch-slips'
  | 'guards'
  | 'role-journeys'
  | 'intermediate-stores'
  | 'search'
  | 'audit';

export const STATIC_TABS: ReadonlySet<string> = new Set([
  'login',
  'mywork',
  'dashboard',
  'dashboard-config',
  'notifications',
  'notification-preferences',
  'notification-admin',
  'reports',
  'report-columns',
  'accounts',
  'credit-notes',
  'approvals',
  'container-audit',
  'pendencies',
  'custody',
  'users',
  'permissions',
  'forms',
  'workflow',
  'masters',
  'options',
  'field-profiles',
  'outcome-heads',
  'department-reasons',
  'verdict-rules',
  'invoice-credit-notes',
  'numbering',
  'settings',
  'templates',
  'history',
  'servicing',
  'batteries',
  'inventory',
  'dismantling',
  'scrap',
  'store-issues',
  'dispatch',
  'department-routing',
  'department-issue',
  'store-routing',
  'store-receiving',
  'department-work',
  'mercury-ledger',
  'offline-ledgers',
  'ac-action-sheet',
  'invoice-finder',
  'store-analysis',
  'management-approval',
  'ecom-returns',
  'ecom-tickets',
  'ecom-portal-check',
  'ecom-handover',
  'ecom-ledger',
  'ecom-reconciliation',
  'ecom-refund-cns',
  'marketplace-import',
  'cn-review',
  'cn-overview',
  'qr-codes',
  'qr-dispatch',
  'product-registrations',
  'transfer-slips',
  'department-receiving',
  'accounts-entry',
  'dispatch-slips',
  'guards',
  'role-journeys',
  'intermediate-stores',
  'search',
  'audit',
]);

// Admin screens (the collapsed "Administration" group opens while one of them is shown).
export const ADMIN_TABS: ReadonlySet<string> = new Set([
  'role-journeys',
  'intermediate-stores',
  'users',
  'permissions',
  'forms',
  'workflow',
  'masters',
  'options',
  'field-profiles',
  'outcome-heads',
  'department-reasons',
  'verdict-rules',
  'invoice-credit-notes',
  'numbering',
  'settings',
  'templates',
  'history',
  'guards',
  'dashboard-config',
  'notification-admin',
  'report-columns',
]);
