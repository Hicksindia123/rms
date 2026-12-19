/**
 * DEC-92: where pieces stand after the receipt back (department_outcome_heads.disposition,
 * snapshotted on each receipt line) plus the two ledger states the analysis shows.
 */
export type DispositionTone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

export const DISPOSITION: Record<string, { label: string; tone: DispositionTone }> = {
  FRESH: { label: 'Fresh · issuable to store', tone: 'success' },
  REPAIRED: { label: 'Repaired · held for dispatch', tone: 'info' },
  NOT_REPAIRED: { label: 'Not repaired · held for dismantling', tone: 'warning' },
  MERCURY: { label: 'Mercury ledger', tone: 'neutral' },
  WASTAGE: { label: 'Wastage', tone: 'danger' },
};

/** The dispositions a received-back head can carry (Admin -> Received-Back Heads). */
export const HEAD_DISPOSITIONS = ['FRESH', 'REPAIRED', 'NOT_REPAIRED'] as const;
export type HeadDisposition = (typeof HEAD_DISPOSITIONS)[number];
