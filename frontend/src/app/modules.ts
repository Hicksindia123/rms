/**
 * Module accent map (DEC-79 §3.3): which colour family a screen belongs to. Purely visual — keyed
 * by ROUTE ID (first hash segment) and by the journey config's stable screen keys, never by DB
 * labels. tokens.css turns `data-module="<key>"` into --module-accent / --module-accent-soft.
 */
import { entryPath } from '@/features/journey/screens';

export type ModuleKey =
  | 'inward'
  | 'unboxing'
  | 'inspection'
  | 'store'
  | 'approvals'
  | 'commercial'
  | 'outward'
  | 'ecommerce'
  | 'inventory'
  | 'insight'
  | 'admin';

const BY_ROUTE: Record<string, ModuleKey> = {
  // Inward / Gate
  gs: 'inward',
  'gs-new': 'inward',
  // Unboxing & Itemisation
  approvals: 'unboxing',
  // Inspection & Analysis
  'store-analysis': 'inspection',
  'container-audit': 'inspection',
  // Store & Routing
  'store-routing': 'store',
  'store-receiving': 'store',
  'department-work': 'store', // DEC-92
  'mercury-ledger': 'store', // DEC-92 P4
  'offline-ledgers': 'insight', // DEC-92 P5
  'ac-action-sheet': 'insight', // DEC-92 P6
  'invoice-finder': 'commercial', // DEC-93
  'department-routing': 'store',
  'department-issue': 'store',
  'department-receiving': 'store',
  'intermediate-stores': 'store',
  'transfer-slips': 'store',
  custody: 'store',
  // Approvals
  'management-approval': 'approvals',
  pendencies: 'approvals',
  // Commercial
  'credit-notes': 'commercial',
  accounts: 'commercial',
  'accounts-entry': 'commercial',
  'dispatch-slips': 'commercial',
  // Outward
  dispatch: 'outward',
  'store-issues': 'outward',
  // E-commerce
  'ecom-returns': 'ecommerce',
  'ecom-tickets': 'ecommerce',
  'ecom-portal-check': 'ecommerce',
  'ecom-handover': 'ecommerce', // DEC-109
  'ecom-ledger': 'ecommerce', // DEC-121
  'ecom-reconciliation': 'ecommerce', // DEC-121
  'ecom-refund-cns': 'ecommerce',
  'marketplace-import': 'ecommerce', // DEC-104
  'cn-review': 'commercial', // DEC-104
  'cn-overview': 'commercial', // DEC-104
  // Product Registration (DEC-83)
  'qr-codes': 'inventory',
  'qr-dispatch': 'outward',
  'product-registrations': 'insight',
  // Inventory & Service
  inventory: 'inventory',
  batteries: 'inventory',
  servicing: 'inventory',
  dismantling: 'inventory',
  scrap: 'inventory',
  // Insight
  mywork: 'insight',
  dashboard: 'insight',
  reports: 'insight',
  search: 'insight',
  notifications: 'insight',
  'notification-preferences': 'insight',
};

/** GS sub-pages belong to the step they serve (`/gs/:id/<third>`). */
const BY_GS_SUBPAGE: Record<string, ModuleKey> = {
  unboxing: 'unboxing',
  itemization: 'unboxing',
  inspection: 'inspection',
  'rm-review': 'approvals',
  'rm-actions': 'approvals',
  'resolution-board': 'approvals',
  'final-actions': 'approvals',
  'cn-decision': 'commercial',
  'party-notification': 'commercial',
  'replacement-slip': 'commercial',
  'closure-certificate': 'commercial',
  handover: 'store',
};

/** Queue steps (journey-queue) take the colour of the screen their items open. */
const BY_ITEM_SCREEN: Record<string, ModuleKey> = {
  'gs-unboxing': 'unboxing',
  'gs-itemization': 'unboxing',
  'gs-inspection': 'inspection',
  'gs-rm-review': 'approvals',
  'gs-final-actions': 'approvals',
  'gs-party-notification': 'commercial',
  'custody-transfer': 'store',
  'accounts-entry-gs': 'commercial',
  'department-receiving': 'store',
  'department-issue': 'store',
  'transfer-slips': 'store',
  'transfer-slip': 'store',
  'gs-store-routing': 'store',
  'gs-store-receiving': 'store',
  'gs-store-analysis': 'inspection',
  'gs-management-approval': 'approvals',
  'ecom-return': 'ecommerce',
  'ecom-handover': 'ecommerce',
  'accounts-docs': 'commercial',
  'dispatch-slips': 'commercial',
};

/** Module of the current page from the hash segments (`#/gs/<id>/unboxing` → unboxing). */
export function moduleOfRoute(segments: readonly (string | undefined)[]): ModuleKey {
  const [first, second, third] = segments;
  if (first === 'gs' && second && second !== 'new' && third) {
    return BY_GS_SUBPAGE[third] ?? 'inward';
  }
  if (first === 'gs' && second === 'new') return 'inward';
  return (first ? BY_ROUTE[first] : undefined) ?? 'admin';
}

/** Module of a journey menu entry (by its screen keys, never its label). */
export function moduleOfEntry(entry: {
  code: string;
  screen_key: string;
  item_screen_key: string | null;
}): ModuleKey {
  if (entry.screen_key === 'journey-queue') {
    return (entry.item_screen_key ? BY_ITEM_SCREEN[entry.item_screen_key] : undefined) ?? 'inward';
  }
  const tab = entryPath(entry).split('?')[0]?.split('/').filter(Boolean)[0] ?? '';
  return BY_ROUTE[tab] ?? 'insight';
}
