import { useEffect, useState } from 'react';
import { GitFork, CheckCircle2, AlertCircle, Plus, Lock } from 'lucide-react';
import { apiRequest, toApiError } from '@/lib/api/client';
import { PageFrame } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  Drawer,
  Field,
  Input,
  Modal,
  Textarea,
} from '@/components/ui';
import { cn } from '@/lib/utils';

export interface WorkflowStage {
  id: string;
  code: string;
  label: string;
  sort_order: number;
}

export interface StepAssignment {
  assignment_type: string;
  role_id: string | null;
  role_code: string | null;
  user_id: string | null;
}

export interface WorkflowStep {
  id: string;
  code: string;
  label: string;
  stage_id: string;
  stage_code?: string;
  form_definition_id: string | null;
  form_code?: string;
  sla_hours: number | null;
  requires_approval: boolean;
  sort_order: number;
  is_active: boolean;
  assignments: StepAssignment[];
}

export interface WorkflowTransition {
  id: string;
  from_step_id: string;
  from_step_code?: string;
  to_step_id: string;
  to_step_code?: string;
  condition: Record<string, unknown> | null;
  system_guards: string[];
  priority: number;
}

export interface WorkflowVersionDetail {
  id: string;
  version_no: number;
  status: string;
  stages: WorkflowStage[];
  steps: WorkflowStep[];
  transitions: WorkflowTransition[];
}

export function WorkflowDesigner() {
  const [workflow, setWorkflow] = useState<WorkflowVersionDetail | null>(null);
  const [selectedStep, setSelectedStep] = useState<WorkflowStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<'columns' | 'diagram' | 'transitions'>('columns');

  // Publish modal state
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [publishReason, setPublishReason] = useState('');
  const [publishing, setPublishing] = useState(false);

  // Step drawer edit state
  const [stepLabel, setStepLabel] = useState('');
  const [savingStep, setSavingStep] = useState(false);

  useEffect(() => {
    let ignore = false;
    apiRequest<{
      has_draft?: boolean;
      draft_version_no?: number;
      latest_published_version?: number;
    }>('/config/workflow/RMS_STANDARD')
      .then((defData) => {
        const verToLoad = defData.has_draft
          ? defData.draft_version_no
          : defData.latest_published_version;
        return apiRequest<WorkflowVersionDetail>(
          `/config/workflow/RMS_STANDARD/versions/${String(verToLoad ?? 1)}`,
        );
      })
      .then((verData) => {
        if (!ignore) {
          setWorkflow(verData);
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          const e = toApiError(err);
          setError(`${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`);
        }
      });
    return () => {
      ignore = true;
    };
  }, []);

  async function reloadWorkflow() {
    const defData = await apiRequest<{
      has_draft?: boolean;
      draft_version_no?: number;
      latest_published_version?: number;
    }>('/config/workflow/RMS_STANDARD');
    const verToLoad = defData.has_draft
      ? defData.draft_version_no
      : defData.latest_published_version;
    const verData = await apiRequest<WorkflowVersionDetail>(
      `/config/workflow/RMS_STANDARD/versions/${String(verToLoad ?? 1)}`,
    );
    setWorkflow(verData);
  }

  async function handleCreateDraft() {
    setError(null);
    try {
      await apiRequest('/config/workflow/RMS_STANDARD/draft', {
        method: 'POST',
      });
      await reloadWorkflow();
      setSuccess('Draft created. You can now edit steps, stages, and transitions.');
    } catch (err: unknown) {
      const e = toApiError(err);
      setError(
        `Failed to create draft: ${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`,
      );
    }
  }

  async function handleSaveStepLabel() {
    if (!selectedStep || !stepLabel.trim()) return;
    setSavingStep(true);
    setError(null);
    try {
      await apiRequest('/config/workflow/RMS_STANDARD/draft/step-label', {
        method: 'PUT',
        query: { step_code: selectedStep.code, new_label: stepLabel },
      });
      setSuccess(`Step '${selectedStep.code}' label updated.`);
      await reloadWorkflow();
      setSelectedStep((prev) => (prev ? { ...prev, label: stepLabel } : null));
    } catch (err: unknown) {
      const e = toApiError(err);
      setError(`${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`);
    } finally {
      setSavingStep(false);
    }
  }

  async function handlePublishDraft() {
    if (!publishReason.trim()) {
      setError('A mandatory reason is required to publish a workflow version.');
      return;
    }
    setPublishing(true);
    setError(null);
    try {
      await apiRequest('/config/workflow/RMS_STANDARD/draft/publish', {
        method: 'POST',
        body: { reason: publishReason },
      });
      setSuccess(`Workflow version published successfully.`);
      setPublishModalOpen(false);
      setPublishReason('');
      await reloadWorkflow();
    } catch (err: unknown) {
      const e = toApiError(err);
      setError(`${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`);
    } finally {
      setPublishing(false);
    }
  }

  const isDraft = workflow?.status === 'DRAFT';

  return (
    <PageFrame width="wide" gap="lg">
      {/* Top Banner */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-card border border-border bg-raised px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex min-w-0 flex-[1_1_18rem] items-start gap-4">
          <span
            className="hidden h-10 w-10 shrink-0 place-items-center rounded-control bg-brand-50 text-brand-600 sm:grid"
            aria-hidden="true"
          >
            <GitFork size={22} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 font-display text-h3 font-bold text-ink-950">
                Workflow Designer: RMS Standard (v{workflow?.version_no || 1})
              </h2>
              <Badge variant={isDraft ? 'warning' : 'success'}>{workflow?.status}</Badge>
            </div>
            <p className="m-0 mt-1 text-sm text-foreground-muted">
              Master Plan §2, §6.5 end-to-end return lifecycle state machine, role assignments, and
              locked system guards.
            </p>
          </div>
        </div>

        {/* View toggles & Action buttons */}
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Workflow view"
            className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-control border border-border bg-raised p-0.5"
          >
            {(
              [
                ['columns', 'Stage Columns'],
                ['diagram', 'Visual Diagram'],
                ['transitions', 'Transitions List'],
              ] as const
            ).map(([view, label]) => (
              <button
                key={view}
                type="button"
                aria-pressed={activeView === view}
                onClick={() => {
                  setActiveView(view);
                }}
                className={cn(
                  'inline-flex min-h-[44px] shrink-0 items-center justify-center whitespace-nowrap rounded-input px-3 text-[0.8125rem] font-semibold transition-colors duration-150 focus-visible:shadow-focus focus-visible:outline-none',
                  activeView === view
                    ? 'bg-surface text-ink-950 shadow-elev-sm'
                    : 'text-foreground-muted hover:bg-surface/60 hover:text-ink-900',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {!isDraft ? (
            <Button
              type="button"
              variant="primary"
              leftIcon={<Plus size={16} aria-hidden="true" />}
              onClick={() => {
                void handleCreateDraft();
              }}
            >
              Create Draft v{(workflow?.version_no || 1) + 1}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              leftIcon={<CheckCircle2 size={16} aria-hidden="true" />}
              onClick={() => {
                setPublishModalOpen(true);
              }}
            >
              Publish Version {workflow.version_no}
            </Button>
          )}
        </div>
      </div>

      {success && (
        <Callout tone="success" role="status">
          {success}
        </Callout>
      )}
      {error && (
        <Callout tone="danger" role="alert" icon={<AlertCircle size={18} aria-hidden="true" />}>
          {error}
        </Callout>
      )}

      {/* VIEW 1: STAGE COLUMNS (kanban: scrolls sideways inside its own container from 768 px,
          stacked on phones) */}
      {activeView === 'columns' && workflow && (
        <div className="workflow-stage-columns flex min-w-0 flex-col gap-4 md:flex-row md:overflow-x-auto md:pb-4">
          {workflow.stages.map((stage) => {
            const stageSteps = workflow.steps.filter((s) => s.stage_id === stage.id);
            return (
              <div
                key={stage.id}
                className="workflow-stage-card flex min-w-0 flex-col gap-3 rounded-card border border-border bg-raised p-4 md:w-[300px] md:flex-none"
              >
                <div className="border-b border-border pb-2">
                  <span className="text-overline font-bold text-foreground-muted">
                    STAGE {stage.sort_order}
                  </span>
                  <h3 className="m-0 mt-1 text-[0.9375rem] font-bold text-ink-900">
                    {stage.label}
                  </h3>
                </div>

                <div className="flex flex-col gap-2">
                  {stageSteps.map((step) => {
                    const isSelected = selectedStep?.id === step.id;
                    return (
                      <button
                        key={step.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedStep(step);
                          setStepLabel(step.label);
                        }}
                        className={cn(
                          'flex w-full min-w-0 flex-col gap-1.5 rounded-control border bg-surface p-3 text-left shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-border-strong hover:shadow-elev-sm focus-visible:shadow-focus focus-visible:outline-none',
                          isSelected
                            ? 'border-brand-600 ring-1 ring-brand-600'
                            : 'border-border-strong',
                        )}
                      >
                        <span className="flex w-full flex-wrap items-center justify-between gap-2">
                          <span className="break-all font-mono text-xs font-bold text-ink-950">
                            {step.code}
                          </span>
                          {step.requires_approval && (
                            <Badge variant="warning">Approval Required</Badge>
                          )}
                        </span>
                        <span className="text-sm font-semibold text-ink-800">{step.label}</span>
                        <span className="text-xs text-foreground-muted">
                          SLA: {step.sla_hours || 4}h | Form: {step.form_code || 'None'}
                        </span>
                        {step.assignments.length > 0 && (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {step.assignments.map((a, i) => (
                              <Badge
                                key={i}
                                variant={a.assignment_type === 'APPROVE' ? 'danger' : 'info'}
                              >
                                {a.role_code} ({a.assignment_type})
                              </Badge>
                            ))}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* VIEW 2: VISUAL READ-ONLY DIAGRAM: the canvas scrolls inside its own container so the
          page never overflows on phones */}
      {activeView === 'diagram' && workflow && (
        <Card className="min-w-0 p-4 sm:p-6">
          <h3 className="m-0 mb-4 text-base font-bold text-ink-950">
            Visual Workflow Transition Flow
          </h3>
          <div className="min-w-0 overflow-x-auto">
            <div className="flex min-w-[900px] flex-col gap-6">
              {workflow.stages.map((stage) => {
                const sSteps = workflow.steps.filter((s) => s.stage_id === stage.id);
                return (
                  <div key={stage.id} className="rounded-control border border-border p-4">
                    <div className="mb-3 text-sm font-bold text-foreground-muted">
                      STAGE {stage.sort_order}: {stage.label}
                    </div>
                    <div className="flex flex-wrap gap-4">
                      {sSteps.map((step) => (
                        <div
                          key={step.id}
                          className="min-w-[160px] rounded-control border border-border-strong bg-raised px-3.5 py-2.5"
                        >
                          <div className="font-mono text-xs font-bold text-ink-950">
                            {step.code}
                          </div>
                          <div className="text-[0.8125rem] font-semibold text-ink-800">
                            {step.label}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>
      )}

      {/* VIEW 3: TRANSITIONS LIST (the table scrolls inside its card on phones) */}
      {activeView === 'transitions' && workflow && (
        <Card className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-border bg-raised text-ink-700">
              <tr>
                <th className="px-4 py-3">From Step</th>
                <th className="px-4 py-3">To Step</th>
                <th className="px-4 py-3">Condition Rule</th>
                <th className="px-4 py-3">System Guards</th>
              </tr>
            </thead>
            <tbody>
              {workflow.transitions.map((tr) => (
                <tr key={tr.id} className="border-b border-border last:border-b-0">
                  <td className="px-4 py-3 font-mono font-semibold text-ink-900">
                    {tr.from_step_code}
                  </td>
                  <td className="px-4 py-3 font-mono font-semibold text-brand-700">
                    {tr.to_step_code}
                  </td>
                  <td className="break-all px-4 py-3 font-mono text-xs text-ink-800">
                    {tr.condition ? JSON.stringify(tr.condition) : 'Always permissible'}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {tr.system_guards.length > 0 ? (
                        tr.system_guards.map((g) => (
                          <Badge key={g} variant="danger" className="font-bold">
                            <Lock size={10} aria-hidden="true" /> {g}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-xs text-ink-700">None</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* Step Drawer (side panel on desktop, full screen on phones) */}
      <Drawer
        isOpen={selectedStep !== null}
        onClose={() => {
          setSelectedStep(null);
        }}
        title={selectedStep ? `Step Details: ${selectedStep.code}` : ''}
        footer={
          <>
            {/* The visible ✕ close button is pinned by tests/e2e/workflow_designer.spec.ts. */}
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setSelectedStep(null);
              }}
            >
              ✕
            </Button>
            {isDraft && (
              <Button
                type="button"
                variant="primary"
                disabled={savingStep}
                onClick={() => {
                  void handleSaveStepLabel();
                }}
              >
                {savingStep ? 'Saving...' : 'Update Step Label'}
              </Button>
            )}
          </>
        }
      >
        {selectedStep && (
          <div className="flex flex-col gap-5">
            <Field label="Step Label">
              {(control) => (
                <Input
                  {...control}
                  type="text"
                  disabled={!isDraft}
                  value={stepLabel}
                  onChange={(e) => {
                    setStepLabel(e.target.value);
                  }}
                />
              )}
            </Field>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-ink-800">Associated Dynamic Form</span>
              <div className="break-all rounded-input border border-border bg-raised p-2 font-mono text-sm text-ink-900">
                {selectedStep.form_code || 'None'}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-ink-800">SLA Target Hours</span>
              <div className="rounded-input border border-border bg-raised p-2 text-sm text-ink-900">
                {selectedStep.sla_hours || 4} hours
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-ink-800">Role Assignments (§3.3)</span>
              <div className="flex flex-col gap-1.5">
                {selectedStep.assignments.map((a, i) => (
                  <div
                    key={i}
                    className="flex justify-between gap-2 rounded-xs bg-raised px-2.5 py-1.5 text-[0.8125rem] text-ink-900"
                  >
                    <span className="min-w-0 break-all">{a.role_code}</span>
                    <span
                      className={cn(
                        'font-semibold',
                        a.assignment_type === 'APPROVE' ? 'text-danger-fg' : 'text-info-fg',
                      )}
                    >
                      {a.assignment_type}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Drawer>

      {/* Publish Modal (data entry: a backdrop click does not discard the reason) */}
      <Modal
        isOpen={publishModalOpen}
        onClose={() => {
          setPublishModalOpen(false);
        }}
        title={`Publish Workflow Version ${String(workflow?.version_no ?? '')}`}
        closeOnBackdrop={false}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setPublishModalOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={publishing}
              onClick={() => {
                void handlePublishDraft();
              }}
            >
              {publishing ? 'Publishing...' : 'Confirm & Publish'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="m-0 text-sm text-foreground-muted">
            Publishing will freeze this workflow snapshot, retire the previous version, and
            immediately govern new consignments. A version reason is mandatory.
          </p>
          <Field label="Version Notes / Reason (Mandatory)">
            {(control) => (
              <Textarea
                {...control}
                value={publishReason}
                onChange={(e) => {
                  setPublishReason(e.target.value);
                }}
                rows={3}
                placeholder="Reason for publishing this workflow version..."
              />
            )}
          </Field>
        </div>
      </Modal>
    </PageFrame>
  );
}
