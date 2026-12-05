import React, { useState } from 'react';
import type { Rule } from '@/lib/rules';
import { Button } from '@/components/ui';

export interface RuleBuilderProps {
  value: Rule | null | undefined;
  onChange: (rule: Rule | null) => void;
  availableFields?: string[];
}

export const RuleBuilder: React.FC<RuleBuilderProps> = ({
  value,
  onChange,
  availableFields = [],
}) => {
  const [mode, setMode] = useState<'visual' | 'json'>('visual');
  const [jsonText, setJsonText] = useState(() => (value ? JSON.stringify(value, null, 2) : ''));
  const [jsonError, setJsonError] = useState<string | null>(null);

  // Normalize rule into group or leaf
  const isGroup = value && ('all' in value || 'any' in value);
  const groupType = value && 'any' in value ? 'any' : 'all';
  const rulesList: Rule[] = isGroup
    ? value.any || value.all || []
    : value && (value.field || value.context || value.op)
      ? [value]
      : [];

  const handleGroupTypeChange = (newType: 'all' | 'any') => {
    if (rulesList.length === 0) {
      onChange(null);
      return;
    }
    if (newType === 'any') {
      onChange({ any: rulesList });
    } else {
      onChange({ all: rulesList });
    }
  };

  const handleAddCondition = () => {
    const newLeaf: Rule = {
      field: availableFields[0] || 'field_key',
      op: 'eq',
      value: '',
    };
    const updated = [...rulesList, newLeaf];
    if (updated.length === 1 && !isGroup) {
      onChange(newLeaf);
    } else {
      onChange(groupType === 'any' ? { any: updated } : { all: updated });
    }
  };

  const handleRemoveCondition = (index: number) => {
    const updated = rulesList.filter((_, i) => i !== index);
    if (updated.length === 0) {
      onChange(null);
    } else if (updated.length === 1) {
      onChange(updated[0] ?? null);
    } else {
      onChange(groupType === 'any' ? { any: updated } : { all: updated });
    }
  };

  const handleUpdateCondition = (index: number, updatedRule: Rule) => {
    const updated = [...rulesList];
    updated[index] = updatedRule;
    if (updated.length === 1 && !isGroup) {
      onChange(updated[0] ?? null);
    } else {
      onChange(groupType === 'any' ? { any: updated } : { all: updated });
    }
  };

  const handleJsonApply = () => {
    setJsonError(null);
    if (!jsonText.trim()) {
      onChange(null);
      return;
    }
    try {
      const parsed = JSON.parse(jsonText) as Rule;
      onChange(parsed);
    } catch (err: unknown) {
      setJsonError((err as Error).message || 'Invalid JSON syntax');
    }
  };

  return (
    <div className="rule-builder min-w-0 rounded-card border border-border bg-raised p-3.5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-ink-900">Rule Logic:</span>
          {rulesList.length > 1 && (
            // Wrapper sizes the control: the legacy `.select` rule (width 100%) beats utilities.
            <div className="w-full sm:w-auto">
              <select
                value={groupType}
                onChange={(e) => {
                  handleGroupTypeChange(e.target.value as 'all' | 'any');
                }}
                className="select"
              >
                <option value="all">Match ALL conditions (AND)</option>
                <option value="any">Match ANY condition (OR)</option>
              </select>
            </div>
          )}
        </div>

        <div className="flex gap-1">
          <button
            type="button"
            className={`btn btn--sm ${mode === 'visual' ? 'btn--primary' : 'btn--ghost'}`}
            onClick={() => {
              setMode('visual');
              setJsonText(value ? JSON.stringify(value, null, 2) : '');
            }}
          >
            Visual
          </button>
          <button
            type="button"
            className={`btn btn--sm ${mode === 'json' ? 'btn--primary' : 'btn--ghost'}`}
            onClick={() => {
              setMode('json');
              setJsonText(value ? JSON.stringify(value, null, 2) : '');
            }}
          >
            JSON
          </button>
        </div>
      </div>

      {mode === 'visual' ? (
        <div>
          {rulesList.length === 0 ? (
            <div className="p-4 text-center text-foreground-muted">
              <p className="m-0 text-sm">No conditions set (always active).</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddCondition}
                className="mt-2"
              >
                + Add Condition
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {rulesList.map((cond, idx) => {
                const isContext = Boolean(cond.context);
                const operand = cond.context || cond.field || '';
                const op: NonNullable<Rule['op']> = cond.op || 'eq';
                const val = cond.value ?? '';
                const isUnary = op === 'empty' || op === 'not_empty';

                return (
                  // Each control sits in a sizing wrapper (the legacy control rules set width 100%):
                  // full width (stacked) on phones, compact widths in one row from 640 px.
                  <div
                    key={idx}
                    className="flex flex-wrap items-center gap-1.5 rounded-xs border border-border bg-surface p-2"
                  >
                    <div className="w-full sm:w-[110px] sm:shrink-0">
                      <select
                        value={isContext ? 'context' : 'field'}
                        onChange={(e) => {
                          const becomesContext = e.target.value === 'context';
                          if (becomesContext) {
                            handleUpdateCondition(idx, {
                              context: 'product_category.code',
                              op,
                              value: val,
                            });
                          } else {
                            handleUpdateCondition(idx, {
                              field: availableFields[0] || 'field_key',
                              op,
                              value: val,
                            });
                          }
                        }}
                        className="select"
                      >
                        <option value="field">Field</option>
                        <option value="context">Context</option>
                      </select>
                    </div>

                    <div className="w-full sm:w-[160px] sm:shrink-0">
                      {isContext ? (
                        <input
                          type="text"
                          value={operand}
                          onChange={(e) => {
                            handleUpdateCondition(idx, {
                              context: e.target.value,
                              op,
                              value: val,
                            });
                          }}
                          placeholder="context.path"
                          className="input"
                        />
                      ) : availableFields.length > 0 ? (
                        <select
                          value={operand}
                          onChange={(e) => {
                            handleUpdateCondition(idx, {
                              field: e.target.value,
                              op,
                              value: val,
                            });
                          }}
                          className="select"
                        >
                          {availableFields.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={operand}
                          onChange={(e) => {
                            handleUpdateCondition(idx, {
                              field: e.target.value,
                              op,
                              value: val,
                            });
                          }}
                          placeholder="field_key"
                          className="input"
                        />
                      )}
                    </div>

                    <div className="w-full sm:w-[130px] sm:shrink-0">
                      <select
                        value={op}
                        onChange={(e) => {
                          const newOp = e.target.value as Rule['op'];
                          handleUpdateCondition(idx, {
                            ...(isContext ? { context: operand } : { field: operand }),
                            op: newOp,
                            value: val,
                          });
                        }}
                        className="select"
                      >
                        <option value="eq">== (eq)</option>
                        <option value="neq">!= (neq)</option>
                        <option value="in">in list</option>
                        <option value="nin">not in</option>
                        <option value="gt">&gt; (gt)</option>
                        <option value="gte">&gt;= (gte)</option>
                        <option value="lt">&lt; (lt)</option>
                        <option value="lte">&lt;= (lte)</option>
                        <option value="empty">is empty</option>
                        <option value="not_empty">not empty</option>
                      </select>
                    </div>

                    {!isUnary && (
                      <div className="min-w-[100px] flex-1">
                        <input
                          type="text"
                          value={
                            Array.isArray(val)
                              ? val.join(', ')
                              : typeof val === 'string'
                                ? val
                                : typeof val === 'number' || typeof val === 'boolean'
                                  ? String(val)
                                  : ''
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            let parsedVal: unknown = raw;
                            if (op === 'in' || op === 'nin') {
                              parsedVal = raw.split(',').map((s) => s.trim());
                            }
                            handleUpdateCondition(idx, {
                              ...(isContext ? { context: operand } : { field: operand }),
                              op,
                              value: parsedVal,
                            });
                          }}
                          placeholder={op === 'in' || op === 'nin' ? 'A, B, C' : 'value'}
                          className="input"
                        />
                      </div>
                    )}

                    <Button
                      type="button"
                      variant="danger-soft"
                      size="sm"
                      className="btn--icon"
                      onClick={() => {
                        handleRemoveCondition(idx);
                      }}
                      title="Remove condition"
                    >
                      ✕
                    </Button>
                  </div>
                );
              })}

              <div className="mt-2">
                <Button type="button" variant="outline" size="sm" onClick={handleAddCondition}>
                  + Add Condition
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="[&_.textarea]:font-mono">
          <textarea
            value={jsonText}
            onChange={(e) => {
              setJsonText(e.target.value);
            }}
            rows={5}
            className="textarea"
            placeholder='{"field": "delivery_mode", "op": "eq", "value": "DIRECT_TRUCK"}'
          />
          {jsonError && (
            <p role="alert" className="m-0 mt-1 text-xs text-danger-fg">
              {jsonError}
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="primary" onClick={handleJsonApply}>
              Apply JSON
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onChange(null);
              }}
            >
              Clear
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
