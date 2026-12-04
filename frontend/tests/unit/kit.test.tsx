import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  ActionMenu,
  Badge,
  Button,
  Calendar,
  Callout,
  ConfirmDialog,
  DialogProvider,
  Field,
  IconButton,
  KeyValueGrid,
  Meter,
  PromptDialog,
  QtyStepper,
  SegmentedControl,
  StatTile,
  StatusBadge,
  Stepper,
  StickyActionBar,
  Tabs,
  Timeline,
  useConfirm,
  usePrompt,
} from '@/components/ui';
import { DataView, PageHeader } from '@/components/erp';
import { statusTone } from '@/lib/statusTone';

// DEC-79 Phase 2: component kit — roles, keyboard, class hooks, behaviour.

describe('Button / IconButton', () => {
  it('emits only the class hooks and handles loading', () => {
    render(
      <Button variant="danger-soft" size="sm" isLoading>
        Delete
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Delete' });
    expect(b).toHaveClass('btn', 'btn--danger-soft', 'btn--sm', 'btn--loading');
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute('aria-busy', 'true');
  });
  it('IconButton needs an accessible name and mirrors it in title', () => {
    render(<IconButton aria-label="Refresh" icon={<span>↻</span>} />);
    const b = screen.getByRole('button', { name: 'Refresh' });
    expect(b).toHaveAttribute('title', 'Refresh');
    expect(b).toHaveClass('btn--icon', 'btn--ghost');
  });
});

describe('Badge / StatusBadge / statusTone', () => {
  it('maps a status code to a tone; the label comes from the caller', () => {
    render(<StatusBadge domain="gs" status="NOT_ALLOWED_HOLD" label="On hold (configured)" />);
    const el = screen.getByText('On hold (configured)');
    expect(el).toHaveClass('badge', 'badge--danger');
    expect(el).toHaveAttribute('data-status', 'NOT_ALLOWED_HOLD');
    expect(statusTone('ecom', 'CLOSED')).toBe('success');
    expect(statusTone('transfer', 'UNKNOWN_CODE')).toBe('info');
  });
  it('renders a decorative dot', () => {
    const { container } = render(
      <Badge variant="success" dot>
        Done
      </Badge>,
    );
    expect(container.querySelector('.badge__dot')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('Tabs / SegmentedControl', () => {
  function TabsHarness() {
    const [v, setV] = useState('a');
    return (
      <Tabs
        label="Sections"
        value={v}
        onChange={setV}
        items={[
          { id: 'a', label: 'Overview' },
          { id: 'b', label: 'Items', count: 3 },
          { id: 'c', label: 'Locked', disabled: true },
          { id: 'd', label: 'Activity' },
        ]}
      >
        <p>panel {v}</p>
      </Tabs>
    );
  }
  it('roving tabindex, arrow keys skip disabled, Home / End, tabpanel', () => {
    render(<TabsHarness />);
    const tabs = screen.getAllByRole('tab');
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeInTheDocument();
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /Items/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: /Items/ }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Activity' }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel a');
    expect(screen.getAllByRole('tab')[0]).toHaveClass('tabs__tab');
  });
  it('SegmentedControl is a radiogroup', () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        label="Status filter"
        value="open"
        onChange={onChange}
        options={[
          { value: 'open', label: 'Open' },
          { value: 'all', label: 'All' },
        ]}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Open' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Open' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('all');
  });
});

describe('Confirm / Prompt', () => {
  it('ConfirmDialog is an alertdialog that focuses Cancel', () => {
    render(
      <ConfirmDialog
        isOpen
        title="Delete rule?"
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        confirmVariant="danger"
      />,
    );
    expect(screen.getByRole('alertdialog', { name: 'Delete rule?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveClass('btn--danger');
  });
  it('PromptDialog keeps Submit disabled until text is entered', () => {
    const onSubmit = vi.fn();
    render(
      <PromptDialog
        isOpen
        title="Reject?"
        fieldLabel="Reason"
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
    const submit = screen.getByRole('button', { name: 'Submit' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: '  damaged  ' } });
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith('damaged');
  });
  it('useConfirm / usePrompt resolve promises', async () => {
    const results: unknown[] = [];
    function Harness() {
      const confirm = useConfirm();
      const prompt = usePrompt();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              void confirm({ title: 'Sure?' }).then((v) => results.push(v));
            }}
          >
            ask
          </button>
          <button
            type="button"
            onClick={() => {
              void prompt({ title: 'Why?', fieldLabel: 'Reason' }).then((v) => results.push(v));
            }}
          >
            prompt
          </button>
        </>
      );
    }
    render(
      <DialogProvider>
        <Harness />
      </DialogProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'ask' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'ask' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'prompt' }));
    fireEvent.change(await screen.findByLabelText(/Reason/), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => {
      expect(results).toEqual([true, false, 'x']);
    });
  });
  it('useConfirm outside the provider fails loudly', () => {
    function Bad() {
      useConfirm();
      return null;
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Bad />)).toThrow(/DialogProvider/);
  });
});

describe('ActionMenu', () => {
  it('opens from the keyboard and runs an item; empty menus render nothing', async () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <ActionMenu
        label="More actions"
        groups={[
          { label: 'Workflow', items: [{ id: 'a', label: 'Plan Routing', onSelect }] },
          {
            label: 'Danger zone',
            items: [{ id: 'c', label: 'Cancel GS', onSelect, danger: true }],
          },
        ]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const item = await screen.findByRole('menuitem', { name: 'Plan Routing' });
    expect(screen.getByRole('menuitem', { name: 'Cancel GS' })).toBeInTheDocument();
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledTimes(1);
    rerender(<ActionMenu label="More actions" groups={[{ items: [] }]} />);
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });
});

describe('Field / QtyStepper / Meter', () => {
  it('wires label, required, hint and error', () => {
    render(
      <Field
        label="Docket"
        id="field-docket"
        required
        hint="From the courier slip"
        error="Required"
      >
        {(p) => <input {...p} />}
      </Field>,
    );
    const input = screen.getByRole('textbox', { name: /Docket/ });
    expect(input).toHaveAttribute('id', 'field-docket');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'field-docket-error field-docket-hint');
    expect(screen.getByLabelText('required')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
  });
  it('QtyStepper clamps and offers a 56px size', () => {
    const onChange = vi.fn();
    render(<QtyStepper value={5} max={5} onChange={onChange} label="Allowed" size="lg" />);
    expect(screen.getByRole('button', { name: 'Increase Allowed' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Increase Allowed' })).toHaveClass('h-14');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Allowed' }));
    expect(onChange).toHaveBeenCalledWith(4);
  });
  it('Meter states', () => {
    const { container, rerender } = render(<Meter value={3} target={5} label="Allocated" />);
    expect(container.firstChild).toHaveAttribute('data-state', 'under');
    rerender(<Meter value={5} target={5} label="Allocated" />);
    expect(container.firstChild).toHaveAttribute('data-state', 'balanced');
    rerender(<Meter value={6} target={5} label="Allocated" />);
    expect(container.firstChild).toHaveAttribute('data-state', 'over');
  });
});

describe('Display components', () => {
  it('KeyValueGrid, Callout, StatTile, Timeline, Stepper, StickyActionBar', () => {
    render(
      <>
        <KeyValueGrid items={[{ label: 'GS no', value: 'GS/1', mono: true }]} />
        <Callout tone="warning" title="Hazard">
          Mercury inside
        </Callout>
        <StatTile label="Open" value={12} href="#/gs" />
        <Timeline items={[{ id: '1', title: 'Created', time: '10:00', actor: 'Anuj' }]} />
        <Stepper
          steps={[
            { id: 'a', label: 'Gate' },
            { id: 'b', label: 'Unbox' },
          ]}
          current={1}
        />
        <StickyActionBar label="GS actions">
          <button type="button">Save</button>
        </StickyActionBar>
      </>,
    );
    expect(screen.getByText('GS no').tagName).toBe('DT');
    expect(screen.getByText('Hazard')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open/ })).toHaveAttribute('href', '#/gs');
    expect(screen.getByText('Created')).toBeInTheDocument();
    expect(screen.getByText('Step 2 of 2')).toBeInTheDocument();
    expect(
      screen.getByRole('navigation', { name: 'Progress' }).querySelector('[aria-current="step"]'),
    ).toHaveTextContent('Unbox');
    expect(screen.getByRole('region', { name: 'GS actions' })).toBeInTheDocument();
  });
  it('Calendar announces date + status and selects', () => {
    const onSelect = vi.fn();
    render(
      <Calendar
        year={2026}
        month={10}
        title="November 2026"
        weekdays={['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']}
        days={{ '2026-11-02': { tone: 'danger', label: 'Missed' } }}
        legend={[{ tone: 'danger', label: 'Missed' }]}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '2026-11-02, Missed' }));
    expect(onSelect).toHaveBeenCalledWith('2026-11-02');
    // 1 Nov 2026 is a Sunday: six leading blanks in a Monday-first grid.
    expect(screen.getAllByRole('row')[1]?.querySelectorAll('td')[6]).toHaveTextContent('1');
  });
});

describe('PageHeader / DataView', () => {
  it('PageHeader: h1 title, back, overflow menu', () => {
    const onBack = vi.fn();
    render(
      <PageHeader
        title="GS/2026-27/00047"
        back={{ label: 'Goods slips', onClick: onBack }}
        menu={{
          label: 'More actions',
          groups: [{ items: [{ id: 'p', label: 'Print tag', onSelect: vi.fn() }] }],
        }}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'GS/2026-27/00047' })).toHaveClass(
      'page__title',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Goods slips' }));
    expect(onBack).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
  });
  it('DataView: x–y of z pager, density toggle persisted, selection', () => {
    window.localStorage.clear();
    const onSel = vi.fn();
    const rows = [{ id: 'a' }, { id: 'b' }];
    const { container } = render(
      <DataView<{ id: string }>
        rows={rows}
        rowKey={(r) => r.id}
        columns={[{ key: 'id', header: 'Id', render: (r) => r.id }]}
        renderCard={(r) => r.id}
        emptyTitle="none"
        page={2}
        pageSize={2}
        total={5}
        onPageChange={vi.fn()}
        densityKey="test"
        selection={{ selected: new Set(['a']), onChange: onSel, rowLabel: (r) => `Select ${r.id}` }}
      />,
    );
    expect(screen.getByText('3–4 of 5')).toBeInTheDocument();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Compact rows' }));
    });
    expect(container.querySelector('.dataview')).toHaveClass('dataview--compact');
    expect(window.localStorage.getItem('rms.dataview.density.test')).toBe('compact');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    expect(onSel).toHaveBeenCalledWith(new Set(['a', 'b']));
  });
  it('DataView loading shows skeleton + status, keeps the toolbar', () => {
    render(
      <DataView<{ id: string }>
        rows={null}
        loading
        rowKey={(r) => r.id}
        columns={[]}
        renderCard={() => null}
        emptyTitle="none"
        toolbar={<span>toolbar here</span>}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(screen.getByText('toolbar here')).toBeInTheDocument();
  });
});
