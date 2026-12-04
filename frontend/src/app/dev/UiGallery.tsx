/**
 * DEV-ONLY component gallery (DEC-79 §4.3) at #/__ui — the review surface for every kit
 * primitive in every state and the page the pixel-diff spec photographs
 * (tests/e2e/ui_gallery.spec.ts). Loaded only when import.meta.env.DEV (App.tsx), so it is not in
 * the production bundle. The texts below are sample strings for this review page only; they are
 * not business data and never reach a real screen.
 */
import { useState, type ReactNode } from 'react';
import { Archive, Boxes, FileText, Plus, Printer, RefreshCw, Trash2 } from 'lucide-react';

import {
  ActionMenu,
  Avatar,
  Badge,
  Button,
  Calendar,
  Callout,
  Card,
  CardFooter,
  CardHeader,
  CardSection,
  Checkbox,
  ConfirmDialog,
  CopyButton,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  Kbd,
  KeyValueGrid,
  LoadingState,
  Meter,
  Modal,
  MonoId,
  Progress,
  PromptDialog,
  QtyStepper,
  SegmentedControl,
  Select,
  Skeleton,
  SkeletonText,
  StatTile,
  StatusBadge,
  Stepper,
  StickyActionBar,
  Tabs,
  Textarea,
  Timeline,
  Tooltip,
  toast,
} from '@/components/ui';
import { DataView, PageHeader } from '@/components/erp';

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section data-gallery-section={id} className="mb-10 scroll-mt-4" aria-labelledby={`g-${id}`}>
      <h2 id={`g-${id}`} className="m-0 mb-4 font-display text-h2 font-semibold text-ink-950">
        {title}
      </h2>
      {children}
    </section>
  );
}

const VARIANTS = [
  'primary',
  'secondary',
  'outline',
  'ghost',
  'danger',
  'danger-soft',
  'link',
] as const;
const ROWS = Array.from({ length: 4 }, (_, i) => ({
  id: `row-${String(i + 1)}`,
  no: `GS/2026-27/0004${String(i + 1)}`,
  party: ['Sample Party A', 'Sample Party B', 'Sample Party C', 'Sample Party D'][i] ?? '',
  qty: [12, 4, 30, 7][i] ?? 0,
  status: ['CATEGORISATION', 'ACCOUNTS_PENDING', 'CLOSED', 'NOT_ALLOWED_HOLD'][i] ?? '',
}));

export function UiGallery() {
  const [tab, setTab] = useState('overview');
  const [seg, setSeg] = useState('open');
  const [qty, setQty] = useState(3);
  const [qtyLg, setQtyLg] = useState(8);
  const [selected, setSelected] = useState<Set<string>>(new Set(['row-2']));
  const [day, setDay] = useState<string | null>('2026-11-12');
  const [overlay, setOverlay] = useState<null | 'modal' | 'confirm' | 'prompt' | 'drawer'>(null);
  const close = () => {
    setOverlay(null);
  };

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-8" data-module="insight">
      <PageHeader
        title="Component gallery"
        subtitle="DEC-79 kit, development only"
        icon={<Boxes size={20} />}
        meta={
          <>
            <StatusBadge domain="gs" status="CATEGORISATION" label="Categorisation" />
            <MonoId value="GS/2026-27/00047" copy />
          </>
        }
        actions={
          <Button variant="primary" leftIcon={<Plus size={16} />}>
            Primary action
          </Button>
        }
        menu={{
          label: 'More actions',
          groups: [
            {
              label: 'Documents',
              items: [
                { id: 'p', label: 'Print tag', icon: <Printer size={16} />, onSelect: close },
              ],
            },
            {
              label: 'Danger zone',
              items: [{ id: 'x', label: 'Cancel', danger: true, onSelect: close }],
            },
          ],
        }}
      />

      <Section id="buttons" title="Buttons">
        <div className="flex flex-col gap-4">
          {(['sm', 'md', 'lg'] as const).map((size) => (
            <div key={size} className="flex flex-wrap items-center gap-3">
              {VARIANTS.map((v) => (
                <Button key={v} variant={v} size={size}>
                  {v}
                </Button>
              ))}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" isLoading>
              Saving
            </Button>
            <Button variant="outline" disabled>
              Disabled
            </Button>
            <Button variant="secondary" leftIcon={<FileText size={16} />}>
              With icon
            </Button>
            <IconButton aria-label="Refresh" icon={<RefreshCw size={16} />} variant="outline" />
            <IconButton aria-label="Delete" icon={<Trash2 size={16} />} variant="danger-soft" />
            <Tooltip content="Archive this record">
              <IconButton aria-label="Archive" icon={<Archive size={16} />} />
            </Tooltip>
          </div>
        </div>
      </Section>

      <Section id="badges" title="Badges and status">
        <div className="flex flex-wrap items-center gap-2">
          {(['default', 'neutral', 'info', 'success', 'warning', 'danger', 'pending'] as const).map(
            (v) => (
              <Badge key={v} variant={v} dot={v === 'success'}>
                {v}
              </Badge>
            ),
          )}
          {ROWS.map((r) => (
            <StatusBadge key={r.id} domain="gs" status={r.status} label={r.status.toLowerCase()} />
          ))}
          <Avatar name="Sample User" />
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
          <CopyButton value="REQ-123" label="Copy request id" />
        </div>
      </Section>

      <Section id="forms" title="Form controls">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Docket number" required hint="As printed on the courier slip">
            {(p) => <input {...p} className="input" defaultValue="DTDC-778812" />}
          </Field>
          <Field label="Cartons" error="Enter at least 1 carton" required>
            {(p) => <input {...p} className="input input--error" defaultValue="0" />}
          </Field>
          <Input id="g-input" placeholder="Search GS or party…" aria-label="Search" />
          <Select
            id="g-select"
            aria-label="Return type"
            value="A"
            onChange={() => undefined}
            options={[
              { value: 'A', label: 'Offline return' },
              { value: 'B', label: 'E-commerce return' },
            ]}
          />
          <Textarea id="g-ta" aria-label="Remarks" placeholder="Remarks (optional)…" />
          <div className="flex flex-wrap items-center gap-4">
            <QtyStepper value={qty} max={10} onChange={setQty} label="Allowed pieces" />
            <QtyStepper value={qtyLg} max={10} onChange={setQtyLg} label="Received" size="lg" />
          </div>
          <Checkbox id="g-cb" label="Full opening confirmed" checked onChange={() => undefined} />
          <SegmentedControl
            label="Status filter"
            value={seg}
            onChange={setSeg}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'overdue', label: 'Overdue' },
              { value: 'all', label: 'All' },
            ]}
          />
        </div>
      </Section>

      <Section id="tabs" title="Tabs">
        <Tabs
          label="Record sections"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'overview', label: 'Overview' },
            { id: 'items', label: 'Items', count: 4 },
            { id: 'activity', label: 'Activity', count: 12 },
            { id: 'locked', label: 'Closure', disabled: true },
          ]}
        >
          <p className="m-0 text-sm text-ink-700">Selected tab: {tab}</p>
        </Tabs>
      </Section>

      <Section id="cards" title="Cards, KPIs, key values, callouts">
        <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile
            label="Open goods slips"
            value="47"
            hint="8 weeks"
            sparkline={[3, 5, 4, 8, 6, 9, 12]}
          />
          <StatTile
            label="Awaiting acceptance"
            value="11"
            tone="warning"
            delta={{ value: '+3', direction: 'up', good: false }}
          />
          <StatTile
            label="Closed"
            value="7"
            tone="success"
            delta={{ value: '+2', direction: 'up', good: true }}
          />
          <StatTile label="Hazard holds" value="0" tone="danger" onClick={close} />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card accent>
            <CardHeader
              title="Gate details"
              subtitle="Recorded at the gate"
              icon={<FileText size={18} />}
              actions={<Button size="sm">Edit</Button>}
            />
            <CardSection>
              <KeyValueGrid
                items={[
                  { label: 'Return type', value: 'E-Commerce Return' },
                  { label: 'Cartons', value: '2' },
                  { label: 'Docket', value: 'DTDC-778812', mono: true, copy: 'DTDC-778812' },
                  { label: 'Received through', value: 'Courier', full: true },
                ]}
              />
            </CardSection>
            <CardFooter>
              <span>Updated 04:14 PM</span>
            </CardFooter>
          </Card>
          <div className="flex flex-col gap-3">
            <Callout tone="info" title="Next step">
              Carton opening is waiting for the inward verifier.
            </Callout>
            <Callout tone="success">Draft saved.</Callout>
            <Callout
              tone="warning"
              title="Missing documents"
              actions={<Button size="sm">Add document</Button>}
            >
              No invoice was recorded at the gate.
            </Callout>
            <Callout tone="danger" title="Hazard">
              Broken with mercury: quarantine before routing.
            </Callout>
          </div>
        </div>
      </Section>

      <Section id="progress" title="Stepper, timeline, progress">
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="flex flex-col gap-5">
            <Stepper
              current={2}
              steps={[
                { id: 'g', label: 'Gate', hint: 'Recorded' },
                { id: 'u', label: 'Carton opening', hint: 'Videos' },
                { id: 'c', label: 'Counting', hint: 'In progress' },
                { id: 'r', label: 'RM review' },
              ]}
            />
            <Progress value={3} max={5} label="Cartons opened" />
            <Meter value={4} target={5} label="Pieces allocated" stateText={{ under: '1 left' }} />
            <Meter value={5} target={5} label="Pieces allocated" />
            <Meter
              value={6}
              target={5}
              label="Pieces allocated"
              stateText={{ over: '1 too many' }}
            />
          </div>
          <Timeline
            label="Activity"
            items={[
              {
                id: '1',
                title: 'Gate entry recorded',
                time: '04 Dec, 10:02',
                actor: 'Gate user',
                tone: 'brand',
              },
              {
                id: '2',
                title: 'Carton opening done',
                time: '04 Dec, 11:40',
                actor: 'Inward verifier',
                tone: 'success',
              },
              {
                id: '3',
                title: 'Edit requested',
                time: '04 Dec, 12:15',
                actor: 'Store',
                tone: 'warning',
                description: 'Quantity on line 2 to be corrected.',
              },
            ]}
          />
        </div>
      </Section>

      <Section id="data" title="Data table and states">
        <DataView
          rows={ROWS}
          rowKey={(r) => r.id}
          rowLabel={(r) => `Open ${r.no}`}
          onRowClick={close}
          densityKey="gallery"
          selection={{ selected, onChange: setSelected, rowLabel: (r) => `Select ${r.no}` }}
          columns={[
            {
              key: 'no',
              header: 'GS no',
              render: (r) => <span className="font-mono">{r.no}</span>,
            },
            { key: 'party', header: 'Party', render: (r) => r.party },
            { key: 'qty', header: 'Qty', align: 'right', render: (r) => r.qty },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <StatusBadge domain="gs" status={r.status} label={r.status.toLowerCase()} />
              ),
            },
          ]}
          renderCard={(r) => (
            <span className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap font-mono">{r.no}</span>
              <StatusBadge domain="gs" status={r.status} label={r.status.toLowerCase()} />
            </span>
          )}
          emptyTitle="No goods slips"
          page={1}
          pageSize={4}
          total={18}
          onPageChange={close}
          totals={{ qty: '53' }}
        />
        <div className="mt-6 grid gap-4 lg:grid-cols-3">
          <EmptyState
            title="No open tasks"
            hint="New tasks appear here when a goods slip reaches your step."
          />
          <ErrorState
            error={{
              message: 'The API did not answer.',
              code: 'NETWORK_ERROR',
              requestId: 'req-7f3a',
            }}
            onRetry={close}
          />
          <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
            <LoadingState label="Loading…" />
            <Skeleton className="h-8 w-full" />
            <SkeletonText lines={3} />
          </div>
        </div>
      </Section>

      <Section id="calendar" title="Calendar">
        <div className="max-w-md">
          <Calendar
            year={2026}
            month={10}
            title="November 2026"
            weekdays={['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']}
            selected={day}
            onSelect={setDay}
            days={{
              '2026-11-02': { tone: 'success', label: 'Confirmed on time' },
              '2026-11-03': { tone: 'warning', label: 'Late' },
              '2026-11-04': { tone: 'danger', label: 'Missed' },
              '2026-11-12': { tone: 'success', label: 'Confirmed on time' },
              '2026-11-13': { tone: 'neutral', label: 'Pending' },
            }}
            legend={[
              { tone: 'success', label: 'Confirmed on time' },
              { tone: 'warning', label: 'Late' },
              { tone: 'danger', label: 'Missed' },
              { tone: 'neutral', label: 'Pending' },
            ]}
          />
        </div>
      </Section>

      <Section id="sticky" title="Sticky action bar">
        <div className="h-56 overflow-y-auto rounded-card border border-border bg-canvas p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <p key={i} className="m-0 mb-3 text-sm text-ink-700">
              Line {i + 1}: the bar sticks to the bottom of its scrolling container.
            </p>
          ))}
          <StickyActionBar label="Gallery actions" summary={<span>2 of 4 lines complete</span>}>
            <Button variant="outline">Save draft</Button>
            <Button variant="primary">Submit</Button>
          </StickyActionBar>
        </div>
      </Section>

      <Section id="overlays" title="Overlays">
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={() => {
              setOverlay('modal');
            }}
          >
            Open modal
          </Button>
          <Button
            onClick={() => {
              setOverlay('confirm');
            }}
          >
            Open confirm
          </Button>
          <Button
            onClick={() => {
              setOverlay('prompt');
            }}
          >
            Open prompt
          </Button>
          <Button
            onClick={() => {
              setOverlay('drawer');
            }}
          >
            Open drawer
          </Button>
          <Button
            onClick={() => {
              toast.success('Saved', 'Draft fields saved successfully.', { duration: 0 });
            }}
          >
            Show toast
          </Button>
          <ActionMenu
            label="Row actions"
            triggerText="Actions"
            groups={[
              {
                label: 'Workflow',
                items: [
                  { id: 'a', label: 'Plan routing', onSelect: close },
                  { id: 'b', label: 'Resolution board', onSelect: close, disabled: true },
                ],
              },
              {
                label: 'Danger zone',
                items: [{ id: 'c', label: 'Cancel GS', danger: true, onSelect: close }],
              },
            ]}
          />
        </div>
      </Section>

      <Modal
        isOpen={overlay === 'modal'}
        onClose={close}
        title="Generate transfer slip"
        footer={
          <>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" onClick={close}>
              Generate
            </Button>
          </>
        }
      >
        <p className="m-0">Three goods slips will be sent to their intermediate stores.</p>
      </Modal>
      <ConfirmDialog
        isOpen={overlay === 'confirm'}
        onClose={close}
        onConfirm={close}
        title="Delete this file?"
        description="Its classification is removed too."
        confirmLabel="Delete file"
        confirmVariant="danger"
      />
      <PromptDialog
        isOpen={overlay === 'prompt'}
        onClose={close}
        onSubmit={close}
        title="Reject this adjustment?"
        fieldLabel="Rejection reason"
        submitLabel="Reject adjustment"
        submitVariant="danger"
      />
      <Drawer
        isOpen={overlay === 'drawer'}
        onClose={close}
        title="Check before creating the GS"
        subtitle="Summary sheet"
        footer={
          <>
            <Button variant="outline" onClick={close}>
              Back
            </Button>
            <Button variant="primary" onClick={close}>
              Submit
            </Button>
          </>
        }
      >
        <KeyValueGrid
          cols={1}
          items={[
            { label: 'Return type', value: 'Offline return' },
            { label: 'Cartons', value: '2' },
          ]}
        />
      </Drawer>
    </div>
  );
}
