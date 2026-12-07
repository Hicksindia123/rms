import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle,
  Cpu,
  Layers,
  Minus,
  PackageOpen,
  Plus,
  RefreshCw,
  Trash2,
  Wrench,
} from 'lucide-react';

import { PageHeader, WorkspaceLayout } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
  Select,
  StickyActionBar,
  Textarea,
} from '@/components/ui';
import { dismantlingApi } from './api';
import type {
  DismantleBatchDetail,
  PartTypeCode,
  PcbModel,
  PcbSupplier,
  StorageContainer,
} from './types';

interface RecoveryPageProps {
  batchId: string;
  onBack: () => void;
  onCompleted: () => void;
}

const PART_TYPES: Array<{
  type: PartTypeCode;
  title: string;
  desc: string;
  color: string;
}> = [
  {
    type: 'TIP',
    title: 'Tip Component',
    desc: 'Outer probe tip assembly',
    color: 'border-brand-400 bg-brand-50/50',
  },
  {
    type: 'BODY',
    title: 'Casing / Body',
    desc: 'Plastic / metal housing frame',
    color: 'border-success bg-success-soft/50',
  },
  {
    type: 'WIRE',
    title: 'Wire & Connector',
    desc: 'Internal / external wiring harness',
    color: 'border-warning bg-warning-soft/50',
  },
  {
    type: 'PCB',
    title: 'PCB Module',
    desc: 'Circuit board & electronics',
    color: 'border-pending bg-pending-soft/50',
  },
];

export function RecoveryPage({ batchId, onBack, onCompleted }: RecoveryPageProps) {
  const [batch, setBatch] = useState<DismantleBatchDetail | null>(null);
  const [containers, setContainers] = useState<StorageContainer[]>([]);
  const [pcbModels, setPcbModels] = useState<PcbModel[]>([]);
  const [pcbSuppliers, setPcbSuppliers] = useState<PcbSupplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Recovery form state
  const [unitsDismantled, setUnitsDismantled] = useState<number>(1);
  const [partQuantities, setPartQuantities] = useState<Record<PartTypeCode, number>>({
    TIP: 0,
    BODY: 0,
    WIRE: 0,
    PCB: 0,
  });
  const [storageAssignments, setStorageAssignments] = useState<
    Record<PartTypeCode, { container_id?: string; partition_id?: string }>
  >({
    TIP: {},
    BODY: {},
    WIRE: {},
    PCB: {},
  });

  // PCB specifics (G-11)
  const [selectedPcbModel, setSelectedPcbModel] = useState<string>('');
  const [selectedPcbSupplier, setSelectedPcbSupplier] = useState<string>('');

  // Scrap specifics
  const [scrapPieces, setScrapPieces] = useState<number>(0);
  const [scrapWeight, setScrapWeight] = useState<string>('');
  const [scrapHazardous, setScrapHazardous] = useState<boolean>(false);
  const [scrapRemarks, setScrapRemarks] = useState<string>('');

  // Submitting & Modals
  const [submitting, setSubmitting] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showAddSupplierModal, setShowAddSupplierModal] = useState(false);
  const [newSupplierName, setNewSupplierName] = useState('');
  const [showAddModelModal, setShowAddModelModal] = useState(false);
  const [newModelName, setNewModelName] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [batchRes, contRes, modelsRes, suppliersRes] = await Promise.all([
        dismantlingApi.getBatch(batchId),
        dismantlingApi.listContainers(),
        dismantlingApi.listPcbModels(),
        dismantlingApi.listPcbSuppliers(),
      ]);
      setBatch(batchRes);
      setContainers(contRes);
      setPcbModels(modelsRes);
      setPcbSuppliers(suppliersRes);

      const remaining = batchRes.total_input_qty - batchRes.total_dismantled_qty;
      setUnitsDismantled(Math.max(1, remaining));
      setPartQuantities({
        TIP: remaining,
        BODY: remaining,
        WIRE: remaining,
        PCB: remaining,
      });

      const initStorage: Record<PartTypeCode, { container_id?: string; partition_id?: string }> = {
        TIP: {},
        BODY: {},
        WIRE: {},
        PCB: {},
      };

      if (batchRes.storage_method_code === 'DEDICATED_CONTAINERS') {
        for (const p of PART_TYPES) {
          const match = contRes.find(
            (c) => c.storage_method === 'DEDICATED_CONTAINERS' && c.dedicated_part_type === p.type,
          );
          if (match) initStorage[p.type] = { container_id: match.id };
        }
      } else {
        const partitionedCont = contRes.find((c) => c.storage_method === 'PARTITIONED_CONTAINER');
        if (partitionedCont) {
          for (const p of PART_TYPES) {
            const part = partitionedCont.partitions.find((cp) => cp.part_type === p.type);
            if (part)
              initStorage[p.type] = { partition_id: part.id, container_id: partitionedCont.id };
          }
        }
      }
      setStorageAssignments(initStorage);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load batch data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        const [batchRes, contRes, modelsRes, suppliersRes] = await Promise.all([
          dismantlingApi.getBatch(batchId),
          dismantlingApi.listContainers(),
          dismantlingApi.listPcbModels(),
          dismantlingApi.listPcbSuppliers(),
        ]);
        setBatch(batchRes);
        setContainers(contRes);
        setPcbModels(modelsRes);
        setPcbSuppliers(suppliersRes);

        const remaining = batchRes.total_input_qty - batchRes.total_dismantled_qty;
        setUnitsDismantled(Math.max(1, remaining));
        setPartQuantities({
          TIP: remaining,
          BODY: remaining,
          WIRE: remaining,
          PCB: remaining,
        });

        const initStorage: Record<PartTypeCode, { container_id?: string; partition_id?: string }> =
          {
            TIP: {},
            BODY: {},
            WIRE: {},
            PCB: {},
          };

        if (batchRes.storage_method_code === 'DEDICATED_CONTAINERS') {
          for (const p of PART_TYPES) {
            const match = contRes.find(
              (c) =>
                c.storage_method === 'DEDICATED_CONTAINERS' && c.dedicated_part_type === p.type,
            );
            if (match) initStorage[p.type] = { container_id: match.id };
          }
        } else {
          const partitionedCont = contRes.find((c) => c.storage_method === 'PARTITIONED_CONTAINER');
          if (partitionedCont) {
            for (const p of PART_TYPES) {
              const part = partitionedCont.partitions.find((cp) => cp.part_type === p.type);
              if (part)
                initStorage[p.type] = { partition_id: part.id, container_id: partitionedCont.id };
            }
          }
        }
        setStorageAssignments(initStorage);
        setLoading(false);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to load batch data');
        setLoading(false);
      }
    })();
  }, [batchId]);

  const remainingBatchUnits = batch ? batch.total_input_qty - batch.total_dismantled_qty : 0;

  const handlePcbModelChange = (modelId: string) => {
    setSelectedPcbModel(modelId);
    const mod = pcbModels.find((m) => m.id === modelId);
    if (mod?.supplier_id) {
      setSelectedPcbSupplier(mod.supplier_id);
    }
  };

  const handleAddSupplier = async () => {
    if (!newSupplierName.trim()) return;
    setModalError(null);
    try {
      const created = await dismantlingApi.createPcbSupplier({ name: newSupplierName.trim() });
      setPcbSuppliers((prev) => [...prev, created]);
      setSelectedPcbSupplier(created.id);
      setShowAddSupplierModal(false);
      setNewSupplierName('');
    } catch (err: unknown) {
      setModalError(
        err instanceof Error
          ? err.message
          : 'Could not add supplier. Masters permissions required or contact admin.',
      );
    }
  };

  const handleAddModel = async () => {
    if (!newModelName.trim() || !selectedPcbSupplier) return;
    setModalError(null);
    try {
      const created = await dismantlingApi.createPcbModel({
        name: newModelName.trim(),
        supplier_id: selectedPcbSupplier,
      });
      setPcbModels((prev) => [...prev, created]);
      setSelectedPcbModel(created.id);
      setShowAddModelModal(false);
      setNewModelName('');
    } catch (err: unknown) {
      setModalError(
        err instanceof Error
          ? err.message
          : 'Could not add model. Masters permissions required or contact admin.',
      );
    }
  };

  const validateBeforeConfirm = (): string | null => {
    if (!batch) return 'Batch not loaded';
    if (unitsDismantled < 1 || unitsDismantled > remainingBatchUnits) {
      return `Units dismantled must be between 1 and ${String(remainingBatchUnits)}`;
    }

    // Check G-11 for PCB
    if (partQuantities.PCB > 0) {
      if (!selectedPcbModel) return 'PCB Model is required';
      if (!selectedPcbSupplier) return 'PCB Supplier is required';
    }

    // Check storage assignments
    for (const p of PART_TYPES) {
      const qty = partQuantities[p.type];
      const storage = storageAssignments[p.type];
      if (qty > 0) {
        if (batch.storage_method_code === 'DEDICATED_CONTAINERS' && !storage.container_id) {
          return `Please select a dedicated container for ${p.type}`;
        }
        if (batch.storage_method_code === 'PARTITIONED_CONTAINER' && !storage.partition_id) {
          return `Please select a container partition for ${p.type}`;
        }
      }
    }

    return null;
  };

  const handleSubmitRecovery = async () => {
    if (!batch) return;
    const valError = validateBeforeConfirm();
    if (valError) {
      setError(valError);
      setShowConfirmModal(false);
      return;
    }

    setSubmitting(true);
    setError(null);

    const partsPayload = PART_TYPES.map((p) => ({
      part_type: p.type,
      qty: partQuantities[p.type],
      pcb_model_id: p.type === 'PCB' && partQuantities.PCB > 0 ? selectedPcbModel : null,
      pcb_supplier_id: p.type === 'PCB' && partQuantities.PCB > 0 ? selectedPcbSupplier : null,
      container_id: storageAssignments[p.type].container_id ?? null,
      partition_id: storageAssignments[p.type].partition_id ?? null,
    }));

    const scrapPayload = {
      qty_pieces: scrapPieces,
      weight_kg: scrapWeight ? parseFloat(scrapWeight) : null,
      hazardous: scrapHazardous,
      remarks: scrapRemarks.trim() || null,
    };

    const idemKey = `recover-${batch.id}-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      await dismantlingApi.recoverBatch(
        batch.id,
        {
          units_dismantled: unitsDismantled,
          parts: partsPayload,
          scrap: scrapPayload,
        },
        idemKey,
      );
      setShowConfirmModal(false);
      onCompleted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record parts recovery');
      setShowConfirmModal(false);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <LoadingState label="Loading recovery workspace..." />;
  }

  if (!batch) {
    return <ErrorState error={{ message: 'Dismantle batch not found' }} onRetry={onBack} />;
  }

  return (
    <WorkspaceLayout
      header={
        <PageHeader
          back={{ label: 'Back to Queue', onClick: onBack }}
          icon={<PackageOpen size={20} />}
          title={<span className="break-all font-mono">{batch.batch_no}</span>}
          meta={
            <Badge variant={batch.status === 'COMPLETED' ? 'success' : 'warning'}>
              {batch.status}
            </Badge>
          }
        />
      }
      notice={
        error ? (
          <ErrorState
            error={{ message: error }}
            onRetry={() => {
              void loadData();
            }}
          />
        ) : undefined
      }
      actionBar={
        /* Kit sticky bar (DEC-79): sits above the phone bottom navigation (--bottom-bar-h). */
        <StickyActionBar
          label="Recovery actions"
          summary={
            <div>
              <div className="text-xs text-foreground-muted">Dismantling:</div>
              <div className="text-sm font-bold text-ink-900">
                {unitsDismantled} Unit(s) &rarr;{' '}
                {Object.values(partQuantities).reduce((a, b) => a + b, 0)} Recovered Parts
              </div>
            </div>
          }
        >
          <Button type="button" variant="outline" onClick={onBack} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              const err = validateBeforeConfirm();
              if (err) {
                setError(err);
                return;
              }
              setShowConfirmModal(true);
            }}
            disabled={submitting}
            leftIcon={<CheckCircle size={16} aria-hidden="true" />}
          >
            Review & Confirm
          </Button>
        </StickyActionBar>
      }
    >
      {/* Reconciliation Card (DEC-19) */}
      <Card className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 font-display text-h3 font-semibold text-ink-950">
              <Layers size={20} aria-hidden="true" className="text-module" />
              Units Dismantling Progress
            </h2>
            <p className="m-0 mt-0.5 text-xs text-foreground-muted">
              Storage:{' '}
              <span className="font-semibold text-ink-700">{batch.storage_method_code}</span> |
              Technician:{' '}
              <span className="font-semibold text-ink-700">{batch.technician_name}</span>
            </p>
          </div>
          <div className="sm:text-right">
            <span className="text-xs text-foreground-muted">Total Progress:</span>
            <div className="font-mono text-lg font-extrabold tabular-nums text-brand-700">
              {batch.total_dismantled_qty} / {batch.total_input_qty} Units
            </div>
          </div>
        </div>

        {/* Stepper for units to dismantle in this recovery */}
        <div className="flex flex-col justify-between gap-3 rounded-control border border-border bg-raised p-3 sm:flex-row sm:items-center">
          <div>
            <label className="text-xs font-bold text-ink-800">
              Units Dismantled in This Session
            </label>
            <p className="m-0 text-xs text-foreground-muted">
              {remainingBatchUnits} input unit(s) remaining in this batch
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={unitsDismantled <= 1}
              onClick={() => {
                setUnitsDismantled((prev) => Math.max(1, prev - 1));
              }}
              aria-label="Decrease units dismantled"
              className="flex h-11 min-h-[44px] w-11 min-w-[44px] items-center justify-center rounded-control border border-border-strong bg-surface text-ink-700 hover:bg-sunken disabled:opacity-40"
            >
              <Minus size={16} aria-hidden="true" />
            </button>
            <input
              type="number"
              aria-label="Units dismantled in this session"
              min={1}
              max={remainingBatchUnits}
              value={unitsDismantled}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10);
                if (!isNaN(val)) {
                  setUnitsDismantled(Math.max(1, Math.min(remainingBatchUnits, val)));
                }
              }}
              className="h-11 w-16 rounded-input border border-border-strong bg-surface text-center font-mono text-base font-bold text-ink-900 focus:shadow-focus focus:outline-none"
            />
            <button
              type="button"
              disabled={unitsDismantled >= remainingBatchUnits}
              onClick={() => {
                setUnitsDismantled((prev) => Math.min(remainingBatchUnits, prev + 1));
              }}
              aria-label="Increase units dismantled"
              className="flex h-11 min-h-[44px] w-11 min-w-[44px] items-center justify-center rounded-control border border-border-strong bg-surface text-ink-700 hover:bg-sunken disabled:opacity-40"
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </Card>

      {/* Four Part-Type Cards (DEC-19 Free Quantities) */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 flex items-center gap-2 font-display text-h3 font-semibold text-ink-950">
            <Wrench size={20} aria-hidden="true" className="text-module" />
            Recovered Spare Parts (Free 0..n yield)
          </h3>
          <span className="text-xs text-foreground-muted">Recorded into Spare Parts Store</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {PART_TYPES.map((part) => {
            const qty = partQuantities[part.type];
            const isPcb = part.type === 'PCB';

            const isDedicated = batch.storage_method_code === 'DEDICATED_CONTAINERS';
            const relevantContainers = containers.filter(
              (c) =>
                c.storage_method === 'DEDICATED_CONTAINERS' && c.dedicated_part_type === part.type,
            );
            const allPartitions = containers
              .flatMap((c) => (c.storage_method === 'PARTITIONED_CONTAINER' ? c.partitions : []))
              .filter((cp) => cp.part_type === part.type);

            return (
              <div
                key={part.type}
                className={`flex min-w-0 flex-col gap-3 rounded-card border-2 p-4 shadow-elev-sm transition-all ${part.color}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="rounded-xs border border-border-strong bg-surface/80 px-2 py-0.5 font-mono text-xs font-bold uppercase text-ink-800">
                      {part.type}
                    </span>
                    <h4 className="m-0 mt-1 font-bold text-ink-900">{part.title}</h4>
                    <p className="m-0 text-xs text-foreground-muted">{part.desc}</p>
                  </div>

                  {/* Quantity Stepper */}
                  <div className="flex items-center gap-1.5 rounded-control border border-border bg-surface p-1">
                    <button
                      type="button"
                      disabled={qty <= 0}
                      onClick={() => {
                        setPartQuantities((prev) => ({
                          ...prev,
                          [part.type]: Math.max(0, prev[part.type] - 1),
                        }));
                      }}
                      aria-label={`Decrease ${part.title} quantity`}
                      className="flex h-11 min-h-[44px] w-11 min-w-[44px] items-center justify-center rounded-control border-0 bg-transparent text-ink-700 hover:bg-sunken disabled:opacity-30"
                    >
                      <Minus size={16} aria-hidden="true" />
                    </button>
                    <input
                      type="number"
                      aria-label={`${part.title} quantity`}
                      min={0}
                      value={qty}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        setPartQuantities((prev) => ({
                          ...prev,
                          [part.type]: Math.max(0, isNaN(val) ? 0 : val),
                        }));
                      }}
                      className="w-12 border-0 bg-transparent p-0 text-center font-mono text-sm font-bold text-ink-900"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setPartQuantities((prev) => ({
                          ...prev,
                          [part.type]: prev[part.type] + 1,
                        }));
                      }}
                      aria-label={`Increase ${part.title} quantity`}
                      className="flex h-11 min-h-[44px] w-11 min-w-[44px] items-center justify-center rounded-control border-0 bg-transparent text-ink-700 hover:bg-sunken"
                    >
                      <Plus size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Storage Target Selector */}
                {qty > 0 && (
                  <div className="flex flex-col gap-2 border-t border-border pt-2">
                    <label className="flex items-center gap-1 text-xs font-semibold text-ink-800">
                      <Barcode size={14} aria-hidden="true" className="text-foreground-muted" />
                      {isDedicated ? 'Dedicated Container' : 'Partition Compartment'}
                    </label>

                    {isDedicated ? (
                      <Select
                        aria-label={`Storage for ${part.type}`}
                        value={storageAssignments[part.type].container_id ?? ''}
                        onChange={(e) => {
                          setStorageAssignments((prev) => ({
                            ...prev,
                            [part.type]: { ...prev[part.type], container_id: e.target.value },
                          }));
                        }}
                        placeholder="-- Select Dedicated Container --"
                        options={relevantContainers.map((c) => ({
                          value: c.id,
                          label: `${c.code} (${c.name ?? c.barcode})`,
                        }))}
                      />
                    ) : (
                      <Select
                        aria-label={`Storage for ${part.type}`}
                        value={storageAssignments[part.type].partition_id ?? ''}
                        onChange={(e) => {
                          setStorageAssignments((prev) => ({
                            ...prev,
                            [part.type]: { ...prev[part.type], partition_id: e.target.value },
                          }));
                        }}
                        placeholder="-- Select Compartment Partition --"
                        options={allPartitions.map((p) => ({
                          value: p.id,
                          label: `Compartment ${p.compartment_code} (${part.type})`,
                        }))}
                      />
                    )}
                  </div>
                )}

                {/* PCB Model and Supplier Expandable Section (G-11) */}
                {isPcb && qty > 0 && (
                  <div className="-mx-4 -mb-4 flex flex-col gap-3 rounded-b-card border-t border-pending-border bg-pending-soft/50 p-4">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-pending-fg">
                      <Cpu size={16} aria-hidden="true" />
                      PCB Mandatory Details
                    </div>

                    {/* PCB Model */}
                    <div>
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                        <label className="text-xs font-semibold text-pending-fg">PCB Model *</label>
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddModelModal(true);
                          }}
                          className="inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-xs font-bold text-pending-fg underline"
                        >
                          + New Model
                        </button>
                      </div>
                      <Select
                        aria-label="PCB Model"
                        value={selectedPcbModel}
                        onChange={(e) => {
                          handlePcbModelChange(e.target.value);
                        }}
                        placeholder="-- Select PCB Model --"
                        options={pcbModels.map((m) => ({
                          value: m.id,
                          label: m.supplier_name ? `${m.name} (${m.supplier_name})` : m.name,
                        }))}
                      />
                    </div>

                    {/* PCB Supplier */}
                    <div>
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                        <label className="text-xs font-semibold text-pending-fg">
                          PCB Supplier *
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddSupplierModal(true);
                          }}
                          className="inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-xs font-bold text-pending-fg underline"
                        >
                          + New Supplier
                        </button>
                      </div>
                      <Select
                        aria-label="PCB Supplier"
                        value={selectedPcbSupplier}
                        onChange={(e) => {
                          setSelectedPcbSupplier(e.target.value);
                        }}
                        placeholder="-- Select PCB Supplier --"
                        options={pcbSuppliers.map((s) => ({
                          value: s.id,
                          label: s.name,
                        }))}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Scrap Section */}
      <Card className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 flex items-center gap-2 font-display text-h3 font-semibold text-ink-950">
            <Trash2 size={20} aria-hidden="true" className="text-foreground-muted" />
            Dismantling Scrap & Waste
          </h3>
          <span className="text-xs text-foreground-muted">Marked for Disposal Register</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Scrap Pieces Count">
            {(control) => (
              <Input
                {...control}
                type="number"
                min={0}
                value={scrapPieces}
                onChange={(e) => {
                  setScrapPieces(Math.max(0, parseInt(e.target.value, 10) || 0));
                }}
              />
            )}
          </Field>

          <Field label="Weight in Kg (Optional)">
            {(control) => (
              <Input
                {...control}
                type="number"
                step="0.001"
                min={0}
                placeholder="e.g. 0.250"
                value={scrapWeight}
                onChange={(e) => {
                  setScrapWeight(e.target.value);
                }}
              />
            )}
          </Field>
        </div>

        {/* Hazardous Toggle */}
        <div className="flex flex-col gap-2 rounded-control border border-border bg-raised p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="hazardous-scrap"
                checked={scrapHazardous}
                onChange={(e) => {
                  setScrapHazardous(e.target.checked);
                }}
                className="h-5 min-h-[44px] w-5 min-w-[44px] cursor-pointer accent-danger"
              />
              <label
                htmlFor="hazardous-scrap"
                className="text-sm font-bold text-ink-900 cursor-pointer"
              >
                Mark as Hazardous Scrap
              </label>
            </div>
            {scrapHazardous && (
              <Badge variant="danger" className="font-bold">
                HAZARDOUS
              </Badge>
            )}
          </div>

          {scrapHazardous && (
            <Callout
              tone="danger"
              icon={<AlertTriangle size={16} aria-hidden="true" />}
              className="text-xs"
            >
              <span>
                Hazardous scrap cannot be disposed without an official manifest reference (
                <code className="font-mono">manifest_ref</code>) from authorized waste agencies.
              </span>
            </Callout>
          )}
        </div>

        <Field label="Scrap Remarks / Reason">
          {(control) => (
            <Textarea
              {...control}
              rows={2}
              placeholder="e.g. Broken casing, crushed PCB traces, oxidization"
              value={scrapRemarks}
              onChange={(e) => {
                setScrapRemarks(e.target.value);
              }}
            />
          )}
        </Field>
      </Card>

      {/* Confirmation Modal */}
      <Modal
        isOpen={showConfirmModal}
        onClose={() => {
          setShowConfirmModal(false);
        }}
        title="Confirm Parts Recovery"
      >
        <div className="flex flex-col gap-4">
          <p className="m-0 text-sm text-foreground-muted">
            You are recording the recovery of parts from <strong>{unitsDismantled}</strong>{' '}
            dismantled unit(s). This will add salvaged stock to the{' '}
            <strong>Spare Parts Store</strong>.
          </p>

          <div className="flex flex-col gap-2 rounded-control border border-border bg-raised p-3 text-xs">
            <div className="border-b border-border pb-1 font-bold text-ink-800">
              Recovered Parts Summary:
            </div>
            {PART_TYPES.map((p) => (
              <div key={p.type} className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink-700">{p.type}:</span>
                <span className="font-mono font-bold tabular-nums text-ink-900">
                  {String(partQuantities[p.type])} pcs
                  {p.type === 'PCB' && partQuantities.PCB > 0 && selectedPcbModel && (
                    <span className="ml-1 text-xs font-normal text-pending-fg">
                      ({pcbModels.find((m) => m.id === selectedPcbModel)?.name})
                    </span>
                  )}
                </span>
              </div>
            ))}
            {(scrapPieces > 0 || scrapWeight) && (
              <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-ink-700">
                <span className="font-semibold">Scrap:</span>
                <span className="font-mono font-bold text-danger-fg">
                  {String(scrapPieces)} pcs {scrapWeight ? `(${scrapWeight} kg)` : ''}
                  {scrapHazardous ? ' [HAZARDOUS]' : ''}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setShowConfirmModal(false);
              }}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                void handleSubmitRecovery();
              }}
              disabled={submitting}
              leftIcon={
                submitting ? (
                  <RefreshCw size={16} aria-hidden="true" className="animate-spin" />
                ) : (
                  <CheckCircle size={16} aria-hidden="true" />
                )
              }
            >
              {submitting ? 'Recording...' : 'Confirm Recovery'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add PCB Supplier Modal */}
      <Modal
        isOpen={showAddSupplierModal}
        onClose={() => {
          setShowAddSupplierModal(false);
        }}
        title="Add PCB Supplier"
      >
        <div className="flex flex-col gap-4">
          {modalError && (
            <Callout tone="danger" role="alert" className="text-xs">
              {modalError}
            </Callout>
          )}
          <Field label="Supplier Name *">
            {(control) => (
              <Input
                {...control}
                value={newSupplierName}
                onChange={(e) => {
                  setNewSupplierName(e.target.value);
                }}
                placeholder="e.g. Apex Electronics Ltd"
              />
            )}
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setShowAddSupplierModal(false);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                void handleAddSupplier();
              }}
            >
              Add Supplier
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add PCB Model Modal */}
      <Modal
        isOpen={showAddModelModal}
        onClose={() => {
          setShowAddModelModal(false);
        }}
        title="Add PCB Model"
      >
        <div className="flex flex-col gap-4">
          {modalError && (
            <Callout tone="danger" role="alert" className="text-xs">
              {modalError}
            </Callout>
          )}
          <Field label="Model Code / Name *">
            {(control) => (
              <Input
                {...control}
                value={newModelName}
                onChange={(e) => {
                  setNewModelName(e.target.value);
                }}
                placeholder="e.g. DMT-PCB-PRO-V3"
              />
            )}
          </Field>
          <Field label="Supplier *">
            {(control) => (
              <Select
                {...control}
                value={selectedPcbSupplier}
                onChange={(e) => {
                  setSelectedPcbSupplier(e.target.value);
                }}
                options={[
                  { value: '', label: '-- Select Supplier --' },
                  ...pcbSuppliers.map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            )}
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setShowAddModelModal(false);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                void handleAddModel();
              }}
            >
              Add Model
            </Button>
          </div>
        </div>
      </Modal>
    </WorkspaceLayout>
  );
}
