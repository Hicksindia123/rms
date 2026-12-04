import type { AuditLogRow, FieldDiff } from '@/features/audit/api';

/**
 * Field-level differences of an audit row. The API returns the changed column names
 * (`changed_fields`, set by the audit trigger on UPDATE) and the old / new row images; the
 * old / new value of each changed column is read from those images. A row without
 * `changed_fields` (INSERT, DELETE, PRINT …) has no field diffs — its payload is shown raw.
 */
export function auditRowDiffs(row: AuditLogRow): FieldDiff[] {
  return (row.changed_fields ?? []).map((field) => ({
    field,
    field_label: field,
    old_value: row.old_values?.[field] ?? null,
    new_value: row.new_values?.[field] ?? null,
  }));
}
