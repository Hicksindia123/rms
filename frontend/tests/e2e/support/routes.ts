/**
 * Route & role matrix for the portal-wide visual tour (DEC-79 Phase 0, docs/UI_TRANSFORMATION_PROMPT.md).
 *
 * Every top-level hash route (`STATIC_TABS` in src/app/App.tsx), the static sub-routes, the record
 * sub-routes (`/gs/:id/...` etc.) and every print page, each with the local UAT user that can open
 * it (grants read from `role_permissions` on 2026-12-04; see RMS_USER_CREDENTIALS.txt section C).
 *
 * Record routes take a real id from the local database (`resolveRecords`, psql in the Supabase
 * container, the same way `lifecycle.ts` runs the integrity check). Run the business-flow specs
 * (offline_replacement_flow, ecommerce_settlement_flow …) first so the records exist; a route whose
 * record is missing is skipped with a reason, never faked.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

import { USERS } from './stack';

/**
 * Where the tour / print artifacts go: the REPO-ROOT test-results/ (git-ignored). Not
 * frontend/test-results/, which Playwright empties at the start of every run (its outputDir), so a
 * phase's "before" set would be lost by the next run. Playwright runs with cwd = frontend/.
 */
export const ARTIFACTS = resolve(process.cwd(), '..', 'test-results');

export const LOCAL = {
  ...USERS,
  management: 'management@rms.local', // MANAGEMENT_VIEWER
  mgmt: 'mgmt@rms.local', // MANAGEMENT (approver)
  opstore: 'opstore@rms.local',
  dtstore: 'dtstore@rms.local',
  ristore: 'ristore@rms.local',
  ecomgate: 'ecomgate@rms.local',
  tickets: 'tickets@rms.local',
  ecomaccounts: 'ecomaccounts@rms.local',
} as const;

/** Records a route needs; each resolves to the newest matching id in the local DB. */
export type RecordKey =
  | 'gs'
  | 'gsEarly'
  | 'gsStore'
  | 'gsMgmt'
  | 'gsAccounts'
  | 'gsClosed'
  | 'creditNote'
  | 'custodyTransfer'
  | 'storeIssue'
  | 'deptRouting'
  | 'transferSlip'
  | 'ecomReturn'
  | 'ecomSheet'
  | 'servicingBatch'
  | 'dismantleBatch'
  | 'user';

const RECORD_SQL: Record<RecordKey, string> = {
  gs: `select id from goods_slips where status <> 'CANCELLED' order by created_at desc limit 1`,
  gsEarly: `select id from goods_slips where status in ('GATE_CREATED','UNBOXING','ITEMIZATION','CATEGORISATION') order by created_at desc limit 1`,
  gsStore: `select gs_id from transfer_slip_gs order by created_at desc limit 1`,
  gsMgmt: `select gs_id from gs_management_approval_requests order by created_at desc limit 1`,
  gsAccounts: `select gs_id from ac_gs_entries order by created_at desc limit 1`,
  gsClosed: `select id from goods_slips where status = 'CLOSED' order by created_at desc limit 1`,
  creditNote: `select id from credit_notes order by created_at desc limit 1`,
  custodyTransfer: `select id from custody_transfers order by created_at desc limit 1`,
  storeIssue: `select id from store_issues order by created_at desc limit 1`,
  deptRouting: `select id from department_routings order by created_at desc limit 1`,
  transferSlip: `select id from transfer_slips order by created_at desc limit 1`,
  ecomReturn: `select id from ecommerce_returns order by created_at desc limit 1`,
  ecomSheet: `select id from ecommerce_action_sheets order by created_at desc limit 1`,
  servicingBatch: `select id from technician_batches order by created_at desc limit 1`,
  dismantleBatch: `select id from dismantle_batches order by created_at desc limit 1`,
  user: `select id from auth.users where email = '${USERS.gate}'`,
};

export type RouteKind = 'tab' | 'sub' | 'record' | 'print';

export interface TourRoute {
  /** Stable name (screenshot file names). */
  id: string;
  /** Hash path without '#'. `:id` is replaced by the record id. */
  path: string;
  user: string;
  kind: RouteKind;
  record?: RecordKey;
}

const tab = (path: string, user: string, id = path.slice(1)): TourRoute => ({
  id,
  path,
  user,
  kind: 'tab',
});
const sub = (id: string, path: string, user: string): TourRoute => ({
  id,
  path,
  user,
  kind: 'sub',
});
const rec = (id: string, path: string, user: string, record: RecordKey): TourRoute => ({
  id,
  path,
  user,
  kind: 'record',
  record,
});
const prt = (id: string, path: string, user: string, record?: RecordKey): TourRoute => ({
  id,
  path,
  user,
  kind: 'print',
  ...(record ? { record } : {}),
});

const A = LOCAL.admin;

/** Every top-level route (STATIC_TABS minus 'login', plus 'gs' / 'gs/new' / 'admin/audit'). */
export const TAB_ROUTES: TourRoute[] = [
  // Daily work & insight
  tab('/mywork', LOCAL.gate, 'mywork-gate'),
  tab('/mywork', LOCAL.aman, 'mywork-aman'),
  tab('/mywork', LOCAL.rm, 'mywork-rm'),
  tab('/mywork', LOCAL.dtstore, 'mywork-dtstore'),
  tab('/mywork', LOCAL.accounts, 'mywork-accounts'),
  tab('/mywork', A, 'mywork-admin'),
  tab('/dashboard', LOCAL.rm),
  tab('/notifications', LOCAL.aman),
  tab('/notification-preferences', LOCAL.aman),
  tab('/reports', LOCAL.rm),
  tab('/search', LOCAL.rm),
  // Inward & GS processing
  tab('/gs', LOCAL.gate),
  tab('/gs/new', LOCAL.gate, 'gs-new'),
  tab('/approvals', LOCAL.rm),
  tab('/container-audit', LOCAL.aman),
  tab('/pendencies', LOCAL.rm),
  // Store & routing
  tab('/transfer-slips', LOCAL.ristore), // DEC-92
  tab('/store-routing', LOCAL.dtstore),
  tab('/store-receiving', LOCAL.dtstore),
  tab('/store-analysis', LOCAL.dtstore),
  tab('/department-routing', LOCAL.aman),
  tab('/department-issue', LOCAL.sahil),
  tab('/department-receiving', LOCAL.sahil),
  tab('/custody', LOCAL.sahil),
  tab('/management-approval', LOCAL.mgmt),
  // Commercial & outward
  tab('/accounts', LOCAL.accounts),
  tab('/accounts-entry', LOCAL.accounts),
  tab('/credit-notes', LOCAL.accounts),
  tab('/dispatch-slips', LOCAL.dispatch),
  tab('/dispatch', LOCAL.dispatch),
  tab('/store-issues', LOCAL.mainstore),
  // E-commerce
  tab('/ecom-returns', LOCAL.ecomgate),
  tab('/ecom-tickets', LOCAL.tickets),
  tab('/ecom-portal-check', LOCAL.tickets),
  tab('/ecom-unboxing', LOCAL.aman),
  tab('/ecom-store-receipts', LOCAL.dtstore),
  tab('/ecom-action-sheets', LOCAL.ecomaccounts),
  // Inventory & service
  tab('/inventory', LOCAL.mainstore),
  tab('/batteries', LOCAL.spm),
  tab('/servicing', LOCAL.tech),
  tab('/dismantling', LOCAL.spt),
  tab('/scrap', LOCAL.spm),
  // Administration (config:view etc. = Super Admin only)
  tab('/admin/audit', LOCAL.rm, 'audit'),
  tab('/role-journeys', A),
  tab('/intermediate-stores', A),
  tab('/users', A),
  tab('/permissions', A),
  tab('/forms', A),
  tab('/workflow', A),
  tab('/masters', A),
  tab('/options', A),
  tab('/field-profiles', A),
  tab('/numbering', A),
  tab('/settings', A),
  tab('/templates', A),
  tab('/history', A),
  tab('/guards', A),
  tab('/dashboard-config', A),
  tab('/notification-admin', A),
  tab('/report-columns', A),
];

/** Sub-routes that need no record. */
export const SUB_ROUTES: TourRoute[] = [
  sub('ecom-returns-new', '/ecom-returns/new', LOCAL.ecomgate),
  sub('custody-store', '/custody/store', LOCAL.sahil),
  sub('department-routing-receiving', '/department-routing/receiving', LOCAL.aman),
  sub('transfer-slips-acknowledge', '/transfer-slips/acknowledge', LOCAL.dtstore),
  sub('servicing-allot', '/servicing/allot', LOCAL.aman),
  ...(
    ['non-functional', 'spare-parts', 'batteries', 'holds', 'adjustments', 'segregation'] as const
  ).map((t) => sub(`inventory-${t}`, `/inventory/${t}`, LOCAL.mainstore)),
  sub('report-r01', '/reports/R-01', LOCAL.rm),
];

/** Record pages (Super Admin, so store / custody scope never hides the record). */
export const RECORD_ROUTES: TourRoute[] = [
  rec('gs-detail', '/gs/:id', A, 'gs'),
  rec('gs-unboxing', '/gs/:id/unboxing', A, 'gsEarly'),
  rec('gs-itemization', '/gs/:id/itemization', A, 'gsEarly'),
  rec('gs-inspection', '/gs/:id/inspection', A, 'gs'),
  rec('gs-rm-review', '/gs/:id/rm-review', A, 'gs'),
  rec('gs-rm-actions', '/gs/:id/rm-actions', A, 'gs'),
  rec('gs-final-actions', '/gs/:id/final-actions', A, 'gsStore'),
  rec('gs-resolution-board', '/gs/:id/resolution-board', A, 'gs'),
  rec('gs-cn-decision', '/gs/:id/cn-decision', A, 'gs'),
  rec('gs-handover', '/gs/:id/handover', A, 'gs'),
  rec('gs-party-notification', '/gs/:id/party-notification', A, 'gsAccounts'),
  rec('store-analysis-gs', '/store-analysis/:id', A, 'gsStore'),
  rec('store-routing-gs', '/store-routing/:id', A, 'gsStore'),
  rec('store-receiving-gs', '/store-receiving/:id', A, 'gsStore'),
  rec('management-approval-gs', '/management-approval/:id', LOCAL.mgmt, 'gsMgmt'),
  rec('accounts-entry-gs', '/accounts-entry/:id', LOCAL.accounts, 'gsAccounts'),
  rec('credit-note', '/credit-notes/:id', LOCAL.accounts, 'creditNote'),
  rec('custody-transfer', '/custody/transfers/:id', A, 'custodyTransfer'),
  rec('transfer-slip', '/transfer-slips/:id', A, 'transferSlip'),
  rec('ecom-return', '/ecom-returns/:id', A, 'ecomReturn'),
  rec('ecom-action-sheet', '/ecom-action-sheets/:id', LOCAL.ecomaccounts, 'ecomSheet'),
  rec('servicing-receive', '/servicing/batches/:id/receive', A, 'servicingBatch'),
  rec('dismantling-recover', '/dismantling/batches/:id/recover', A, 'dismantleBatch'),
  rec('user-activity', '/users/:id/activity', A, 'user'),
];

/** The nine print pages (archetype H). */
export const PRINT_ROUTES: TourRoute[] = [
  prt('print-gs-tag', '/gs/:id/tag', A, 'gs'),
  prt('print-transfer-note', '/custody/transfers/:id/note', A, 'custodyTransfer'),
  prt('print-replacement-slip', '/gs/:id/replacement-slip', A, 'gs'),
  prt('print-credit-note', '/credit-notes/:id/print', LOCAL.accounts, 'creditNote'),
  prt('print-store-issue', '/store-issues/:id/print', A, 'storeIssue'),
  prt('print-din', '/department-routing/:id/print', A, 'deptRouting'),
  prt('print-closure-certificate', '/gs/:id/closure-certificate', A, 'gsClosed'),
  prt('print-report', '/reports/R-01/print', LOCAL.rm),
  prt('print-ecom-action-sheet', '/ecom-action-sheets/:id', LOCAL.ecomaccounts, 'ecomSheet'),
];

export const ALL_ROUTES: TourRoute[] = [
  ...TAB_ROUTES,
  ...SUB_ROUTES,
  ...RECORD_ROUTES,
  ...PRINT_ROUTES,
];

/** Newest id per record key from the local Supabase DB (null = no such record yet). */
export function resolveRecords(): Record<RecordKey, string | null> {
  const container = process.env.RMS_DB_CONTAINER ?? 'supabase_db_rms';
  const keys = Object.keys(RECORD_SQL) as RecordKey[];
  const sql = keys.map((k) => `select '${k}' as k, (${RECORD_SQL[k]})::text as v;`).join('\n');
  const out = execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf-8' },
  );
  const found = Object.fromEntries(keys.map((k) => [k, null])) as Record<RecordKey, string | null>;
  for (const line of out.split(/\r?\n/)) {
    const [k, v] = line.split('\t');
    if (k && k in found) found[k as RecordKey] = v ? v : null;
  }
  return found;
}

/** The concrete path of a route, or null when its record does not exist. */
export function concretePath(
  route: TourRoute,
  records: Record<RecordKey, string | null>,
): string | null {
  if (!route.record) return route.path;
  const id = records[route.record];
  return id ? route.path.replace(':id', id) : null;
}

/** Screenshot-safe name for a route at a width. */
export function shotName(route: TourRoute, width: number): string {
  return `${route.id}-${String(width)}`;
}
