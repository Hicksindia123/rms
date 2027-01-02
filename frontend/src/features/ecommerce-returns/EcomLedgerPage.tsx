/**
 * DEC-121: Damaged, Other Brand and Wrong/Different goods at Intermediate Store RI (one ledger per
 * quality), the pieces at vendors, and the one configuration of what may go to a vendor.
 */
import React, { useCallback, useState } from 'react';
import { ArchiveX, RefreshCw } from 'lucide-react';

import { DataView, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  StatTile,
  Tabs,
} from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

import {
  NARROW_TABLE,
  onlineApi,
  VENDOR_STATE,
  type Dispatch,
  type Dispatches,
  type Ledger,
  type LedgerEntry,
  type RiEntry,
  type RiQuality,
  type VendorRule,
  type VendorRules,
} from './online';
import { NumberBox, PieceForm } from './onlineParts';
import { useCommand } from './useCommand';

const nameOf = (x: { product_code: string | null; product_name: string }) =>
  x.product_code ? `${x.product_name} (${x.product_code})` : x.product_name;
const MOVE: Record<string, string> = {
  RECEIVED: 'Received at RI',
  CORRECTED_IN: 'Quality corrected: added',
  CORRECTED_OUT: 'Quality corrected: removed',
  VENDOR_SENT: 'Sent to vendor',
  VENDOR_RECEIVED: 'Received back from vendor',
  VENDOR_OK: 'Checked: OK, to Packaging',
  VENDOR_FAULTY: 'Checked: still faulty',
};
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

type Command = ReturnType<typeof useCommand>;
const Messages: React.FC<{ command: Command }> = ({ command }) => (
  <>
    {command.done ? (
      <Callout tone="success" role="status">
        {command.done}
      </Callout>
    ) : null}
    {command.error ? (
      <>
        <ErrorState error={command.error} title="Not saved" />
        <ul className="m-0 pl-5 text-sm">
          {Object.values(command.error.fieldErrors)
            .flat()
            .map((m) => (
              <li key={m}>{m}</li>
            ))}
        </ul>
      </>
    ) : null}
  </>
);

const TextField: React.FC<{
  label: string;
  value: string;
  type?: string;
  max?: number;
  list?: string;
  onChange: (v: string) => void;
}> = ({ label, value, type = 'text', max = 500, list, onChange }) => (
  <label className="block space-y-1 text-sm font-medium">
    {label}
    <Input
      type={type}
      list={list}
      maxLength={max}
      className="min-h-[44px]"
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  </label>
);

const VendorBadge: React.FC<{ e: RiEntry }> = ({ e }) => (
  <span className="flex flex-wrap gap-1">
    {e.vendor_pending > 0 ? <Badge variant="warning">Send To Vendor - Pending</Badge> : null}
    {e.vendor_state && e.vendor_state !== 'NOT_SENT' ? (
      <Badge variant={e.vendor_state === 'FULLY_RECEIVED' ? 'success' : 'info'}>
        {VENDOR_STATE[e.vendor_state]}
      </Badge>
    ) : null}
    {e.to_check > 0 ? <Badge variant="warning">Check {e.to_check} pc</Badge> : null}
  </span>
);

const EntryDialog: React.FC<{
  id: string;
  mayAct: boolean;
  onClose: () => void;
  onChanged: () => void;
}> = ({ id, mayAct, onClose, onChanged }) => {
  const fetcher = useCallback(() => onlineApi.ledgerEntry(id), [id]);
  const query = useApiQuery<LedgerEntry>(fetcher);
  const command = useCommand();
  const [ok, setOk] = useState('0');
  const [faulty, setFaulty] = useState('0');
  const [remarks, setRemarks] = useState('');
  const e = query.data?.entry;
  const sum = Number(ok) + Number(faulty);
  return (
    <Modal isOpen onClose={onClose} title="Ledger entry" size="lg" closeOnBackdrop={false}>
      {query.error ? <ErrorState error={query.error} onRetry={query.reload} /> : null}
      {!e && !query.error ? <LoadingState label="Loading the entry…" /> : null}
      {e ? (
        <div className="space-y-4" data-testid="ledger-entry">
          <p className="m-0 break-words">
            <strong>{nameOf(e)}</strong>
            <br />
            {e.return_no} · {formatDate(e.entry_date)} · Order {e.order_id}
            {e.found_desc ? ` · Found: ${e.found_desc}` : ''}
            {e.instead_of ? ` · Received instead of ${e.instead_of}` : ''}
          </p>
          <p className="m-0 text-sm">
            Received {e.received_qty ?? '—'} · Available {e.available} · To send {e.vendor_pending}{' '}
            · Sent {e.vendor_sent} · Received back {e.vendor_back} · At vendor {e.at_vendor}
          </p>
          <Messages command={command} />
          {mayAct && e.to_check > 0 ? (
            <div
              className="space-y-3 rounded-lg border border-border p-3"
              data-testid="vendor-check"
            >
              <p className="m-0 text-sm font-semibold">
                {e.to_check} pc came back from the vendor. Check them.
              </p>
              <div className="flex flex-wrap gap-3">
                <NumberBox
                  label="OK, to Packaging"
                  name={nameOf(e)}
                  value={ok}
                  max={e.to_check}
                  onChange={setOk}
                />
                <NumberBox
                  label="Still faulty"
                  name={nameOf(e)}
                  value={faulty}
                  max={e.to_check}
                  onChange={setFaulty}
                />
              </div>
              <TextField label="Remarks" value={remarks} onChange={setRemarks} />
              <Button
                type="button"
                className="min-h-[44px]"
                disabled={command.busy || !Number.isInteger(sum) || sum < 1 || sum > e.to_check}
                onClick={() =>
                  void command
                    .run('Check saved.', async (key) => {
                      query.setData(
                        await onlineApi.vendorCheck(
                          id,
                          {
                            ok_qty: Number(ok),
                            faulty_qty: Number(faulty),
                            remarks: remarks.trim() || null,
                          },
                          key,
                        ),
                      );
                    })
                    .then((saved) => {
                      if (!saved) return;
                      setOk('0');
                      setFaulty('0');
                      onChanged();
                    })
                }
              >
                Save the check
              </Button>
            </div>
          ) : null}
          <h3 className="m-0 text-sm font-semibold">History</h3>
          <ol className="m-0 list-none divide-y divide-border p-0 text-sm">
            {query.data?.moves.map((m, i) => (
              <li key={`${m.at}-${String(i)}`} className="py-2">
                <span className="font-semibold">
                  {MOVE[m.kind] ?? m.kind}: {m.qty}
                </span>
                <span className="block break-words text-xs text-foreground-muted">
                  {[
                    formatDateTime(m.at),
                    m.by_name,
                    m.dispatch_no,
                    m.vendor_name,
                    m.challan_no ? `Challan ${m.challan_no}` : null,
                    m.reference,
                    m.on_date ? `Date ${formatDate(m.on_date)}` : null,
                    m.remarks,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ol>
          {query.data?.moves.length === 0 ? <p className="m-0 text-sm">Not received yet.</p> : null}
        </div>
      ) : null}
    </Modal>
  );
};

const LedgerTab: React.FC<{ quality: RiQuality }> = ({ quality }) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(true);
  const [entry, setEntry] = useState<string | null>(null);
  const fetcher = useCallback(
    () =>
      onlineApi.ledger({
        quality,
        date_from: from || undefined,
        date_to: to || undefined,
        q: q.trim() || undefined,
        open_only: open,
      }),
    [quality, from, to, q, open],
  );
  const query = useApiQuery<Ledger>(fetcher);
  const total = query.data?.totals.find((t) => t.quality_code === quality);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label="Received" value={total?.received ?? 0} />
        <StatTile label="Available at RI" value={total?.available ?? 0} />
        <StatTile label="Send To Vendor - Pending" value={total?.vendor_pending ?? 0} />
        <StatTile label="At vendor" value={total?.at_vendor ?? 0} />
        <StatTile label="Back, to check" value={total?.to_check ?? 0} />
      </div>
      <Card className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
        <TextField label="GS no., Order ID or product" value={q} max={100} onChange={setQ} />
        <TextField label="Goods date from" type="date" value={from} onChange={setFrom} />
        <TextField label="Goods date to" type="date" value={to} onChange={setTo} />
        <label className="flex min-h-[44px] items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={open}
            onChange={(e) => {
              setOpen(e.target.checked);
            }}
          />
          Only entries with goods left
        </label>
      </Card>
      {query.data?.truncated ? (
        <Callout tone="warning">
          Only the newest entries are shown. Choose dates to see others.
        </Callout>
      ) : null}
      <div className={NARROW_TABLE}>
        <DataView
          rows={query.data?.rows ?? null}
          loading={query.loading}
          error={query.error}
          onRetry={query.reload}
          rowKey={(e) => e.id}
          rowLabel={(e) => `Open ${e.return_no} ${e.product_name}`}
          onRowClick={(e) => {
            setEntry(e.id);
          }}
          emptyTitle="No goods in this ledger"
          columns={[
            {
              key: 'gs',
              header: 'GS No. / Date',
              render: (e) => (
                <span className="whitespace-nowrap">
                  {e.return_no}
                  <span className="block text-xs font-normal">{formatDate(e.entry_date)}</span>
                </span>
              ),
            },
            {
              key: 'product',
              header: 'Product',
              render: (e) => (
                <>
                  {nameOf(e)}
                  {e.found_desc ? (
                    <span className="block text-xs text-foreground-muted">
                      Found: {e.found_desc}
                    </span>
                  ) : null}
                  {e.instead_of ? (
                    <span className="block text-xs text-foreground-muted">
                      Received instead of {e.instead_of}
                    </span>
                  ) : null}
                </>
              ),
            },
            {
              key: 'rec',
              header: 'Received',
              align: 'right',
              render: (e) => e.received_qty ?? '—',
            },
            {
              key: 'avail',
              header: 'Available',
              align: 'right',
              render: (e) => e.available,
            },
            { key: 'sent', header: 'Sent', align: 'right', render: (e) => e.vendor_sent },
            { key: 'back', header: 'Received back', align: 'right', render: (e) => e.vendor_back },
            { key: 'pend', header: 'At vendor', align: 'right', render: (e) => e.at_vendor },
            { key: 'state', header: 'Vendor', render: (e) => <VendorBadge e={e} /> },
            { key: 'remarks', header: 'Remarks', render: (e) => e.receive_note ?? '—' },
          ]}
          renderCard={(e) => (
            <div className="space-y-1 text-sm">
              <p className="m-0 break-words font-semibold">{nameOf(e)}</p>
              <p className="m-0 break-words text-xs text-foreground-muted">
                {e.return_no} · {formatDate(e.entry_date)}
                {e.found_desc ? ` · Found: ${e.found_desc}` : ''}
                {e.instead_of ? ` · Received instead of ${e.instead_of}` : ''}
              </p>
              <p className="m-0 text-xs">
                Received {e.received_qty ?? '—'} · Available {e.available} · Sent {e.vendor_sent} ·
                Received back {e.vendor_back} · At vendor {e.at_vendor}
              </p>
              {e.receive_note ? <p className="m-0 break-words text-xs">{e.receive_note}</p> : null}
              <VendorBadge e={e} />
            </div>
          )}
        />
      </div>
      {entry ? (
        <EntryDialog
          key={entry}
          id={entry}
          mayAct={query.data?.can_act ?? false}
          onChanged={query.reload}
          onClose={() => {
            setEntry(null);
          }}
        />
      ) : null}
    </div>
  );
};

const ReceiveBack: React.FC<{
  dispatch: Dispatch;
  command: Command;
  onClose: () => void;
  onDone: (d: Dispatches) => void;
}> = ({ dispatch, command, onClose, onDone }) => {
  const [on, setOn] = useState(today());
  const [reference, setReference] = useState('');
  const [remarks, setRemarks] = useState('');
  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      size="lg"
      title={`Received back: ${dispatch.dispatch_no}`}
    >
      <div className="space-y-3">
        <Callout tone="info">
          Pieces from a vendor are checked by RI before they count as Good.
        </Callout>
        <TextField label="Date received" type="date" value={on} onChange={setOn} />
        <TextField label="Reference no." max={100} value={reference} onChange={setReference} />
        <TextField label="Remarks" value={remarks} onChange={setRemarks} />
        {command.error ? <Messages command={command} /> : null}
        <PieceForm
          testId="vendor-receive"
          rows={dispatch.lines
            .filter((l) => l.pending > 0)
            .map((l) => ({ id: l.entry_id, title: nameOf(l), sub: l.return_no, max: l.pending }))}
          label="Received"
          button="Save received pieces"
          busy={command.busy}
          disabled={on === ''}
          onSubmit={(lines) =>
            void command
              .run('Received pieces saved.', async (key) => {
                onDone(
                  await onlineApi.vendorReceive(
                    dispatch.id,
                    {
                      received_on: on,
                      reference: reference.trim() || null,
                      remarks: remarks.trim() || null,
                      lines,
                    },
                    key,
                  ),
                );
              })
              .then((ok) => {
                if (ok) onClose();
              })
          }
        />
      </div>
    </Modal>
  );
};

const VendorTab: React.FC = () => {
  const pendingFetcher = useCallback(
    () => onlineApi.ledger({ quality: 'DAMAGED', vendor_only: true, open_only: true }),
    [],
  );
  const pending = useApiQuery<Ledger>(pendingFetcher);
  const listFetcher = useCallback(() => onlineApi.dispatches(), []);
  const list = useApiQuery<Dispatches>(listFetcher);
  const command = useCommand();
  const [vendor, setVendor] = useState('');
  const [challan, setChallan] = useState('');
  const [on, setOn] = useState(today());
  const [remarks, setRemarks] = useState('');
  const [back, setBack] = useState<Dispatch | null>(null);
  const rows = (pending.data?.rows ?? []).filter((e) => e.vendor_pending > 0);
  const waiting = rows.reduce((n, e) => n + e.vendor_pending, 0);
  const done = (d: Dispatches) => {
    list.setData(d);
    pending.reload();
  };
  return (
    <div className="space-y-4">
      <Messages command={command} />
      <section
        aria-label="Send To Vendor - Pending"
        className="space-y-3 rounded-xl border border-border bg-surface p-4"
      >
        <h2 className="m-0 text-base font-semibold">Send To Vendor - Pending ({waiting} pc)</h2>
        {pending.error ? <ErrorState error={pending.error} onRetry={pending.reload} /> : null}
        {!pending.data && !pending.error ? <LoadingState label="Loading…" /> : null}
        {pending.data && rows.length === 0 ? (
          <p className="m-0 text-sm">No damaged goods wait for a vendor.</p>
        ) : null}
        {rows.length > 0 && !pending.data?.can_act ? (
          <ul className="m-0 list-none divide-y divide-border p-0 text-sm">
            {rows.map((e) => (
              <li key={e.id} className="py-2">
                {nameOf(e)} · {e.return_no} · {e.vendor_pending} pc
              </li>
            ))}
          </ul>
        ) : null}
        {rows.length > 0 && pending.data?.can_act ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <TextField
                label="Vendor name"
                list="vendor-names"
                max={200}
                value={vendor}
                onChange={setVendor}
              />
              <datalist id="vendor-names">
                {list.data?.vendors.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
              <TextField
                label="Challan / reference no."
                max={100}
                value={challan}
                onChange={setChallan}
              />
              <TextField label="Date sent" type="date" value={on} onChange={setOn} />
              <TextField label="Remarks" value={remarks} onChange={setRemarks} />
            </div>
            <PieceForm
              testId="vendor-send"
              start="none"
              rows={rows.map((e) => ({
                id: e.id,
                title: nameOf(e),
                sub: `${e.return_no} · ${formatDate(e.entry_date)}`,
                max: e.vendor_pending,
              }))}
              label="Send"
              button="Send to vendor"
              busy={command.busy}
              disabled={vendor.trim().length < 2 || challan.trim() === '' || on === ''}
              onSubmit={(lines) =>
                void command
                  .run('Goods sent to the vendor.', async (key) => {
                    done(
                      await onlineApi.send(
                        {
                          vendor_name: vendor.trim(),
                          challan_no: challan.trim(),
                          sent_on: on,
                          remarks: remarks.trim() || null,
                          lines,
                        },
                        key,
                      ),
                    );
                  })
                  .then((ok) => {
                    if (!ok) return;
                    setChallan('');
                    setRemarks('');
                  })
              }
            />
          </>
        ) : null}
      </section>
      <div className={NARROW_TABLE}>
        <DataView
          rows={list.data?.rows ?? null}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          rowKey={(d) => d.id}
          emptyTitle="Nothing was sent to a vendor yet"
          columns={[
            {
              key: 'no',
              header: 'Dispatch',
              render: (d) => (
                <>
                  <span className="font-semibold">{d.dispatch_no}</span>
                  <span className="block text-xs">{formatDate(d.sent_on)}</span>
                </>
              ),
            },
            {
              key: 'vendor',
              header: 'Vendor',
              render: (d) => (
                <>
                  {d.vendor_name}
                  <span className="block text-xs text-foreground-muted">
                    Challan {d.challan_no}
                  </span>
                </>
              ),
            },
            {
              key: 'goods',
              header: 'Goods',
              render: (d) => (
                <ul className="m-0 min-w-48 list-none p-0">
                  {d.lines.map((l) => (
                    <li key={l.entry_id}>
                      {nameOf(l)}: {l.sent}
                      <span className="block text-xs text-foreground-muted">{l.return_no}</span>
                    </li>
                  ))}
                </ul>
              ),
            },
            { key: 'sent', header: 'Sent', align: 'right', render: (d) => d.sent },
            { key: 'back', header: 'Received back', align: 'right', render: (d) => d.received },
            { key: 'pending', header: 'Pending', align: 'right', render: (d) => d.pending },
            { key: 'state', header: 'Status', render: (d) => <State d={d} /> },
            {
              key: 'do',
              header: '',
              render: (d) => <BackButton d={d} mayAct={list.data?.can_act} onClick={setBack} />,
            },
          ]}
          renderCard={(d) => (
            <div className="space-y-2 text-sm">
              <p className="m-0 font-semibold">
                {d.dispatch_no} · {d.vendor_name}
              </p>
              <p className="m-0 text-xs text-foreground-muted">
                {formatDate(d.sent_on)} · Challan {d.challan_no}
                {d.remarks ? ` · ${d.remarks}` : ''}
              </p>
              <p className="m-0 break-words text-xs">
                {d.lines.map((l) => `${nameOf(l)}, ${l.return_no}: ${String(l.sent)}`).join('; ')}
              </p>
              <p className="m-0 text-xs">
                Sent {d.sent} · Received back {d.received} · Pending {d.pending}
              </p>
              <State d={d} />
              <BackButton d={d} mayAct={list.data?.can_act} onClick={setBack} />
            </div>
          )}
        />
      </div>
      {back ? (
        <ReceiveBack
          key={back.id}
          dispatch={back}
          command={command}
          onDone={done}
          onClose={() => {
            setBack(null);
          }}
        />
      ) : null}
    </div>
  );
};

const State: React.FC<{ d: Dispatch }> = ({ d }) => (
  <Badge variant={d.state === 'FULLY_RECEIVED' ? 'success' : 'warning'}>
    {VENDOR_STATE[d.state]}
  </Badge>
);
const BackButton: React.FC<{
  d: Dispatch;
  mayAct: boolean | undefined;
  onClick: (d: Dispatch) => void;
}> = ({ d, mayAct, onClick }) =>
  mayAct && d.pending > 0 ? (
    <Button
      type="button"
      variant="outline"
      className="min-h-[44px]"
      aria-label={`Receive back ${d.dispatch_no}`}
      onClick={() => {
        onClick(d);
      }}
    >
      Receive back
    </Button>
  ) : null;

const RulesTab: React.FC<{ mayEdit: boolean }> = ({ mayEdit }) => {
  const fetcher = useCallback(() => onlineApi.rules(), []);
  const query = useApiQuery<VendorRules>(fetcher);
  const command = useCommand();
  const [q, setQ] = useState('');
  if (query.error) return <ErrorState error={query.error} onRetry={query.reload} />;
  if (!query.data) return <LoadingState label="Loading the vendor list…" />;
  const needle = q.trim().toLowerCase();
  const list = (title: string, rows: VendorRule[], none: string) => {
    const shown = rows
      .filter((r) => !needle || `${r.name} ${r.code}`.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.eligible !== null) - Number(a.eligible !== null))
      .slice(0, 50);
    return (
      <section
        aria-label={title}
        className="space-y-2 rounded-xl border border-border bg-surface p-4"
      >
        <h2 className="m-0 text-base font-semibold">{title}</h2>
        <ul className="m-0 list-none divide-y divide-border p-0">
          {shown.map((r) => {
            const id = r.subcategory_id ?? r.product_id ?? r.code;
            return (
              <li
                key={id}
                className="flex flex-col gap-2 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="min-w-0 break-words">
                  {r.name} <span className="text-xs text-foreground-muted">{r.code}</span>
                </span>
                <select
                  className="min-h-[44px] rounded-md border border-border bg-surface px-3"
                  aria-label={`Send to vendor: ${r.name}`}
                  disabled={!mayEdit || command.busy}
                  value={r.eligible === null ? '' : r.eligible ? 'yes' : 'no'}
                  onChange={(e) => {
                    const v = e.target.value;
                    void command.run('Vendor list saved.', async (key) => {
                      query.setData(
                        await onlineApi.setRule(
                          {
                            ...(r.subcategory_id ? { subcategory_id: r.subcategory_id } : {}),
                            ...(r.product_id ? { product_id: r.product_id } : {}),
                            eligible: v === '' ? null : v === 'yes',
                          },
                          key,
                        ),
                      );
                    });
                  }}
                >
                  <option value="">{none}</option>
                  <option value="yes">Send to vendor</option>
                  <option value="no">Not sent to vendor</option>
                </select>
              </li>
            );
          })}
        </ul>
        {shown.length === 0 ? <p className="m-0 text-sm">Nothing matches the search.</p> : null}
        {shown.length === 50 ? (
          <p className="m-0 text-xs text-foreground-muted">
            The first 50 are shown. Search for others.
          </p>
        ) : null}
      </section>
    );
  };
  return (
    <div className="space-y-4">
      <Callout tone="info">
        A product rule comes before the rule of its sub-category. A change applies to goods handed
        over from now on.
      </Callout>
      <Messages command={command} />
      <TextField label="Search product or sub-category" value={q} max={100} onChange={setQ} />
      {list('Sub-categories', query.data.subcategories, 'No rule (not sent)')}
      {list('Products', query.data.products, 'As the sub-category')}
    </div>
  );
};

export const EcomLedgerPage: React.FC = () => {
  const [tab, setTab] = useState<string>('DAMAGED');
  const [version, setVersion] = useState(0);
  const headFetcher = useCallback(
    () => onlineApi.ledger({ quality: 'DAMAGED', open_only: true }),
    [],
  );
  const head = useApiQuery<Ledger>(headFetcher);
  if (head.error && !head.data)
    return (
      <div className="mx-auto max-w-6xl p-4 sm:p-6">
        <ErrorState error={head.error} onRetry={head.reload} title="Could not load the ledger" />
      </div>
    );
  if (!head.data) return <LoadingState label="Loading the ledger…" />;
  const ri = head.data.qualities.filter((q) => q.code !== 'GOOD');
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-ledger">
      <PageHeader
        title="E-Commerce Goods Ledger"
        icon={<ArchiveX size={20} aria-hidden="true" />}
        subtitle="Goods of the online returns that did not go to Packaging, at Intermediate Store RI."
        actions={
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            onClick={() => {
              head.reload();
              setVersion((v) => v + 1);
            }}
          >
            Refresh
          </Button>
        }
      />
      <Tabs
        label="Ledgers"
        value={tab}
        onChange={setTab}
        items={[
          ...ri.map((q) => ({ id: q.code, label: q.label })),
          { id: 'VENDOR', label: 'Send To Vendor' },
          { id: 'RULES', label: 'Vendor products' },
        ]}
      >
        <div key={`${tab}-${String(version)}`} className="pt-4">
          {tab === 'VENDOR' ? (
            <VendorTab />
          ) : tab === 'RULES' ? (
            <RulesTab mayEdit={head.data.can_edit_rules} />
          ) : (
            <LedgerTab quality={tab as RiQuality} />
          )}
        </div>
      </Tabs>
    </div>
  );
};
