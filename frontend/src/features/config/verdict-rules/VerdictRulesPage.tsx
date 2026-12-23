import { useCallback, useMemo, useRef, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';

import { PageFrame, PageHeader } from '@/components/erp';
import {
  AsyncCombobox,
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Select,
  type ComboboxOption,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import {
  createRule,
  fetchVerdictRules,
  scopeText,
  searchRuleProducts,
  updateRule,
  verdictText,
  type RuleScope,
  type RuleVerdict,
  type VerdictRule,
  type VerdictRules,
} from './api';

export interface VerdictRulesPageProps {
  canConfigure: boolean;
}

const VERDICT_TONE: Record<RuleVerdict, 'success' | 'danger' | 'neutral'> = {
  ALLOWED: 'success',
  NOT_ALLOWED: 'danger',
  RI_DECIDES: 'neutral',
};

const SCOPE_TEXT: Record<RuleScope, string> = {
  CATEGORY: 'Category',
  SUBCATEGORY: 'Sub-category',
  PRODUCT: 'Product',
};

type Editing = { rule: VerdictRule | null } | null;

/**
 * Admin -> Verdict Rules (DEC-95): automatic Allowed / Not Allowed for the Intermediate Store RI.
 * For a product + condition with an active rule (the narrowest scope wins: product, then
 * sub-category, then category) the system decides the goods-slip line and RI cannot change it;
 * "RI decides" hands one product or sub-category back to RI. Rules are deactivated, never
 * deleted; their scope and condition are fixed (add a new rule instead).
 */
export function VerdictRulesPage({ canConfigure }: VerdictRulesPageProps) {
  const fetcher = useCallback(() => fetchVerdictRules(), []);
  const { data, error, loading, reload, setData } = useApiQuery<VerdictRules>(fetcher);
  const [showInactive, setShowInactive] = useState(false);
  const [q, setQ] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);

  const refresh = (message: string) => {
    fetchVerdictRules().then(
      (res) => {
        setData(res);
        setNotice(message);
      },
      (err: unknown) => {
        setActionError(toApiError(err));
      },
    );
  };

  const toggleActive = (r: VerdictRule) => {
    setBusyId(r.id);
    setActionError(null);
    setNotice(null);
    updateRule(r.id, { is_active: !r.is_active }).then(
      () => {
        setBusyId(null);
        refresh(
          `${r.condition_label} (${scopeText(r)}) is now ${r.is_active ? 'inactive' : 'active'}.`,
        );
      },
      (err: unknown) => {
        setBusyId(null);
        setActionError(toApiError(err));
      },
    );
  };

  // One card per scope (category › sub-category › product), rules in condition order.
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = new Map<string, { title: string; scope: RuleScope; rules: VerdictRule[] }>();
    for (const r of data?.rules ?? []) {
      if (!showInactive && !r.is_active) continue;
      const title = scopeText(r);
      if (needle && !`${title} ${r.condition_label}`.toLowerCase().includes(needle)) continue;
      const k = `${r.scope_type}:${r.category_id ?? r.subcategory_id ?? r.product_id ?? ''}`;
      const g = out.get(k) ?? { title, scope: r.scope_type, rules: [] };
      g.rules.push(r);
      out.set(k, g);
    }
    return [...out.values()];
  }, [data, q, showInactive]);

  return (
    <PageFrame>
      <PageHeader
        title="Verdict Rules"
        subtitle="Automatic Allowed / Not Allowed for the Intermediate Store RI. A rule decides the line and locks it; RI decides only lines without a rule."
        actions={
          canConfigure && data ? (
            <Button
              type="button"
              onClick={() => {
                setEditing({ rule: null });
              }}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              Add rule
            </Button>
          ) : undefined
        }
      />

      {notice ? (
        <Callout tone="success" role="status">
          {notice}
        </Callout>
      ) : null}
      {actionError ? <ErrorState error={actionError} title="The change was not saved" /> : null}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 sm:w-80">
          <label htmlFor="vrule-search" className="form-label">
            Search
          </label>
          <Input
            id="vrule-search"
            value={q}
            placeholder="Category, product or condition"
            onChange={(e) => {
              setQ(e.target.value);
            }}
          />
        </div>
        <div className="flex min-h-11 items-center">
          <Checkbox
            id="vrule-inactive"
            label="Show inactive rules"
            checked={showInactive}
            onChange={(e) => {
              setShowInactive(e.target.checked);
            }}
          />
        </div>
      </div>

      {error ? (
        <ErrorState error={error} onRetry={reload} title="Could not load the verdict rules" />
      ) : loading || !data ? (
        <LoadingState label="Loading verdict rules…" />
      ) : groups.length === 0 ? (
        <EmptyState
          title={data.rules.length === 0 ? 'No verdict rules yet' : 'No rule matches'}
          hint={
            data.rules.length === 0
              ? 'Without rules the Intermediate Store RI decides every line.'
              : 'Change the search or show inactive rules.'
          }
        />
      ) : (
        <ul
          className="m-0 grid list-none grid-cols-1 gap-4 p-0 lg:grid-cols-[repeat(auto-fill,minmax(min(100%,460px),1fr))]"
          data-testid="verdict-rules"
        >
          {groups.map((g) => (
            <li key={`${g.scope}:${g.title}`} className="min-w-0">
              <Card as="article" className="flex h-full min-w-0 flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="m-0 break-words font-display text-h3 font-semibold text-ink-950 [overflow-wrap:anywhere]">
                    {g.title}
                  </h2>
                  <Badge variant="info">{SCOPE_TEXT[g.scope]}</Badge>
                </div>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {g.rules.map((r) => (
                    <li
                      key={r.id}
                      className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"
                      data-testid={`vrule-${r.id}`}
                    >
                      <div className="min-w-0">
                        <p className="m-0 break-words text-sm font-semibold text-ink-900 [overflow-wrap:anywhere]">
                          {r.condition_label}
                        </p>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-foreground-muted">
                          <Badge variant={VERDICT_TONE[r.verdict]}>
                            {verdictText(r.verdict, data.labels)}
                          </Badge>
                          {r.fixed_action_label ? (
                            <Badge variant="info">Fixed: {r.fixed_action_label}</Badge>
                          ) : null}
                          {r.route_department_label ? (
                            <Badge variant="purple">
                              Route: {r.route_department_label}
                              {r.route_sub_reason_label ? ` · ${r.route_sub_reason_label}` : ''}
                            </Badge>
                          ) : null}
                          {r.is_active ? null : <Badge variant="warning">Inactive</Badge>}
                          {r.condition_is_active ? null : (
                            <Badge variant="warning">Condition inactive</Badge>
                          )}
                          <span>
                            used {r.usage_count} time{r.usage_count === 1 ? '' : 's'}
                          </span>
                        </span>
                        {r.note ? (
                          <p className="m-0 mt-1 break-words text-xs text-foreground-muted">
                            {r.note}
                          </p>
                        ) : null}
                      </div>
                      {canConfigure ? (
                        <div className="flex shrink-0 flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              setEditing({ rule: r });
                            }}
                            leftIcon={<Pencil size={16} aria-hidden="true" />}
                            aria-label={`Edit ${r.condition_label} (${g.title})`}
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            variant={r.is_active ? 'ghost' : 'outline'}
                            disabled={busyId === r.id}
                            onClick={() => {
                              toggleActive(r);
                            }}
                            aria-label={`${r.is_active ? 'Deactivate' : 'Activate'} ${r.condition_label} (${g.title})`}
                          >
                            {r.is_active ? 'Deactivate' : 'Activate'}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {editing && data ? (
        <RuleFormModal
          data={data}
          rule={editing.rule}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(r, created) => {
            setEditing(null);
            refresh(
              `${created ? 'Added' : 'Saved'} ${r.condition_label} (${scopeText(r)}): ${verdictText(
                r.verdict,
                data.labels,
              )}.`,
            );
          }}
        />
      ) : null}
    </PageFrame>
  );
}

// --- add / edit ----------------------------------------------------------------------------------

function RuleFormModal({
  data,
  rule,
  onClose,
  onSaved,
}: {
  data: VerdictRules;
  rule: VerdictRule | null;
  onClose: () => void;
  onSaved: (r: VerdictRule, created: boolean) => void;
}) {
  const [scope, setScope] = useState<RuleScope>('SUBCATEGORY');
  const [categoryId, setCategoryId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [productId, setProductId] = useState('');
  const [conditionId, setConditionId] = useState('');
  const [verdict, setVerdict] = useState<RuleVerdict | ''>(rule?.verdict ?? '');
  // DEC-96: optional fixed final action (Allowed rules) and fixed department / reason.
  const [action, setAction] = useState(rule?.fixed_action_code ?? '');
  const [dept, setDept] = useState(rule?.route_department_code ?? '');
  const [deptReason, setDeptReason] = useState(rule?.route_sub_reason_code ?? '');
  const [note, setNote] = useState(rule?.note ?? '');
  const [why, setWhy] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  // G-16: one key per opened form, reused on retry.
  const idem = useRef(newIdempotencyKey());

  const category = data.categories.find((c) => c.id === categoryId);
  const verdictOptions = (['NOT_ALLOWED', 'ALLOWED', 'RI_DECIDES'] as const).map((v) => ({
    value: v,
    label: verdictText(v, data.labels),
  }));
  const loadProducts = useCallback(async (text: string): Promise<ComboboxOption[]> => {
    const rows = await searchRuleProducts(text);
    return rows.map((p) => ({
      value: p.id,
      label: p.name,
      sublabel: [p.category_name, p.subcategory_name, p.code].filter(Boolean).join(' · '),
    }));
  }, []);

  const scopeOk =
    rule !== null ||
    (scope === 'CATEGORY' && categoryId !== '') ||
    (scope === 'SUBCATEGORY' && subcategoryId !== '') ||
    (scope === 'PRODUCT' && productId !== '');
  const reasons = data.departments.find((d) => d.code === dept)?.reasons ?? [];
  const fixedAction = verdict === 'ALLOWED' && action !== '' ? action : null;
  const reasonOk = dept === '' || reasons.length === 0 || deptReason !== '';
  const valid = scopeOk && (rule !== null || conditionId !== '') && verdict !== '' && reasonOk;
  const fixed = {
    fixed_action_code: fixedAction,
    route_department_code: dept || null,
    route_sub_reason_code: dept && reasons.length > 0 ? deptReason || null : null,
  };

  const submit = () => {
    if (verdict === '') return;
    setSaving(true);
    setSaveError(null);
    const call =
      rule === null
        ? createRule(
            {
              scope_type: scope,
              ...(scope === 'CATEGORY' ? { category_id: categoryId } : {}),
              ...(scope === 'SUBCATEGORY' ? { subcategory_id: subcategoryId } : {}),
              ...(scope === 'PRODUCT' ? { product_id: productId } : {}),
              condition_field_id: conditionId,
              verdict,
              ...fixed,
              note: note.trim() || null,
              reason: why.trim() || null,
            },
            idem.current,
          )
        : updateRule(rule.id, {
            verdict,
            ...fixed,
            note: note.trim() || null,
            reason: why.trim() || null,
          });
    call.then(
      (r) => {
        setSaving(false);
        onSaved(r, rule === null);
      },
      (err: unknown) => {
        setSaving(false);
        setSaveError(toApiError(err));
      },
    );
  };

  return (
    <Modal
      isOpen
      size="md"
      onClose={onClose}
      title={rule ? `Edit rule · ${rule.condition_label}` : 'Add verdict rule'}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!valid || saving}
            isLoading={saving}
            onClick={submit}
          >
            {rule ? 'Save' : 'Add rule'}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-3.5">
        {rule ? (
          <p className="m-0 break-words text-sm text-foreground-muted">
            {SCOPE_TEXT[rule.scope_type]}: {scopeText(rule)} · {rule.condition_label}. The scope and
            condition are fixed; to change them deactivate this rule and add a new one. A change
            applies to verdicts finalised from now on.
          </p>
        ) : (
          <>
            <div>
              <label htmlFor="vrule-scope" className="form-label">
                Applies to
              </label>
              <Select
                id="vrule-scope"
                value={scope}
                options={[
                  { value: 'CATEGORY', label: 'A whole category' },
                  { value: 'SUBCATEGORY', label: 'A sub-category' },
                  { value: 'PRODUCT', label: 'One product' },
                ]}
                onChange={(e) => {
                  const v = e.target.value;
                  setScope(v === 'CATEGORY' || v === 'PRODUCT' ? v : 'SUBCATEGORY');
                }}
              />
            </div>
            {scope !== 'PRODUCT' ? (
              <div>
                <label htmlFor="vrule-category" className="form-label">
                  Category
                </label>
                <Select
                  id="vrule-category"
                  placeholder="Choose a category"
                  value={categoryId}
                  options={data.categories.map((c) => ({ value: c.id, label: c.name }))}
                  onChange={(e) => {
                    setCategoryId(e.target.value);
                    setSubcategoryId('');
                  }}
                />
              </div>
            ) : null}
            {scope === 'SUBCATEGORY' ? (
              <div>
                <label htmlFor="vrule-subcategory" className="form-label">
                  Sub-category
                </label>
                <Select
                  id="vrule-subcategory"
                  placeholder={category ? 'Choose a sub-category' : 'Choose the category first'}
                  disabled={!category}
                  value={subcategoryId}
                  options={(category?.subcategories ?? []).map((s) => ({
                    value: s.id,
                    label: s.name,
                  }))}
                  onChange={(e) => {
                    setSubcategoryId(e.target.value);
                  }}
                />
              </div>
            ) : null}
            {scope === 'PRODUCT' ? (
              <div>
                <label htmlFor="vrule-product" className="form-label">
                  Product
                </label>
                <AsyncCombobox
                  id="vrule-product"
                  name="product"
                  ariaLabel="Product"
                  placeholder="Search by name or code"
                  value={productId}
                  loadOptions={loadProducts}
                  onChange={setProductId}
                />
              </div>
            ) : null}
            <div>
              <label htmlFor="vrule-condition" className="form-label">
                Condition
              </label>
              <Select
                id="vrule-condition"
                placeholder="Choose a condition"
                value={conditionId}
                options={data.conditions
                  .filter((c) => c.is_active)
                  .map((c) => ({ value: c.id, label: c.label }))}
                onChange={(e) => {
                  setConditionId(e.target.value);
                }}
              />
            </div>
          </>
        )}
        <div>
          <label htmlFor="vrule-verdict" className="form-label">
            Verdict
          </label>
          <Select
            id="vrule-verdict"
            placeholder="Choose the verdict"
            value={verdict}
            options={verdictOptions}
            helperText="RI decides = no automatic verdict here (an exception to a wider rule)."
            onChange={(e) => {
              const v = verdictOptions.find((o) => o.value === e.target.value);
              setVerdict(v ? v.value : '');
            }}
          />
        </div>
        {verdict === 'ALLOWED' ? (
          <div>
            <label htmlFor="vrule-action" className="form-label">
              Fixed final action (optional)
            </label>
            <Select
              id="vrule-action"
              placeholder="Store chooses in the Analysis"
              value={action}
              options={data.actions.map((a) => ({ value: a.code, label: a.label }))}
              helperText="The store's Analysis must keep these pieces on this action."
              onChange={(e) => {
                setAction(e.target.value);
              }}
            />
          </div>
        ) : null}
        <div>
          <label htmlFor="vrule-dept" className="form-label">
            Fixed department (optional)
          </label>
          <Select
            id="vrule-dept"
            placeholder="Store chooses when routing"
            value={dept}
            options={data.departments.map((d) => ({ value: d.code, label: d.label }))}
            helperText="The store must route these pieces to this department."
            onChange={(e) => {
              setDept(e.target.value);
              setDeptReason('');
            }}
          />
        </div>
        {dept && reasons.length > 0 ? (
          <div>
            <label htmlFor="vrule-dept-reason" className="form-label">
              Department reason
            </label>
            <Select
              id="vrule-dept-reason"
              placeholder="Choose the reason"
              value={deptReason}
              options={reasons.map((r) => ({ value: r.code, label: r.label }))}
              error={reasonOk ? undefined : 'This department needs a reason'}
              onChange={(e) => {
                setDeptReason(e.target.value);
              }}
            />
          </div>
        ) : null}
        <div>
          <label htmlFor="vrule-note" className="form-label">
            Note (optional)
          </label>
          <Input
            id="vrule-note"
            value={note}
            maxLength={500}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor="vrule-why" className="form-label">
            Reason for the change (optional, kept in the config history)
          </label>
          <Input
            id="vrule-why"
            value={why}
            maxLength={500}
            onChange={(e) => {
              setWhy(e.target.value);
            }}
          />
        </div>
        {saveError ? <ErrorState error={saveError} title="Not saved" /> : null}
      </div>
    </Modal>
  );
}
