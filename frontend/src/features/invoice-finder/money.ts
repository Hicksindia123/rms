/**
 * DEC-93: exact money arithmetic for the Party Invoice Finder. The API sends rates / quantities
 * as decimal strings ("87.22", "16.5170370"); amounts are computed with BigInt integers in paise
 * and rounded once, half-up, to the paisa. No floating point touches a money value.
 */

/** value = units / 10^scale (non-negative only: rates and quantities are never negative). */
export interface Dec {
  units: bigint;
  scale: number;
}

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
const INR_INT = new Intl.NumberFormat('en-IN');

export function parseDecimal(text: string | null | undefined): Dec | null {
  if (text == null) return null;
  const m = DECIMAL.exec(text.trim());
  if (!m) return null;
  const frac = m[2] ?? '';
  return { units: BigInt((m[1] ?? '0') + frac), scale: frac.length };
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** Whole-number quantity typed by the user: digits only, at most 9 (no sign, no decimals). */
export const QTY_PATTERN = /^\d{0,9}$/;

export type QtyParse = { kind: 'empty' } | { kind: 'ok'; qty: bigint } | { kind: 'invalid' };

export function parseQty(input: string): QtyParse {
  const s = input.trim();
  if (s === '') return { kind: 'empty' };
  if (!/^\d{1,9}$/.test(s)) return { kind: 'invalid' };
  return { kind: 'ok', qty: BigInt(s) };
}

/** qty x rate (less an optional line discount %), in paise, rounded half-up. null = no rate. */
export function amountPaise(
  qty: bigint,
  rate: string | null,
  discountPct: string | null = null,
): bigint | null {
  const r = parseDecimal(rate);
  if (!r) return null;
  // paise = qty * R / 10^s * 100 * (100*10^t - D) / (100*10^t)
  //       = qty * R * (100*10^t - D) / (10^s * 10^t)
  const d = parseDecimal(discountPct) ?? { units: 0n, scale: 0 };
  const hundred = 100n * pow10(d.scale);
  if (d.units > hundred) return null;
  const num = qty * r.units * (hundred - d.units);
  const den = pow10(r.scale) * pow10(d.scale);
  return (num * 2n + den) / (2n * den);
}

/** GST on a taxable amount in paise: taxable x pct / 100, rounded half-up. null = no GST %. */
export function gstPaise(taxable: bigint, pct: string | null): bigint | null {
  const g = parseDecimal(pct);
  if (!g) return null;
  const num = taxable * g.units;
  const den = 100n * pow10(g.scale);
  return (num * 2n + den) / (2n * den);
}

/** Is the entered quantity above the invoice quantity? (exact, decimal-safe) */
export function exceeds(qty: bigint, invoiceQty: string): boolean {
  const q = parseDecimal(invoiceQty);
  if (!q) return false;
  return qty * pow10(q.scale) > q.units;
}

/** ₹ with Indian digit grouping and two decimals: 218050n -> "₹2,180.50". */
export function formatPaise(paise: bigint): string {
  const rupees = paise / 100n;
  const rest = (paise % 100n).toString().padStart(2, '0');
  return `₹${INR_INT.format(rupees)}.${rest}`;
}

/** A source decimal as ₹ with at least 2 decimals and every source decimal kept. */
export function formatRate(rate: string): string {
  const m = DECIMAL.exec(rate.trim());
  if (!m) return rate;
  const frac = (m[2] ?? '').padEnd(2, '0');
  return `₹${INR_INT.format(BigInt(m[1] ?? '0'))}.${frac}`;
}

/** A source quantity with Indian digit grouping ("45000" -> "45,000", "12.5" kept). */
export function formatQty(qty: string): string {
  const m = DECIMAL.exec(qty.trim());
  if (!m) return qty;
  return INR_INT.format(BigInt(m[1] ?? '0')) + (m[2] ? `.${m[2]}` : '');
}

/** DEC-97: a server decimal amount ("686.66", "-13.34") as ₹ with Indian grouping, exact. */
export function rupees(value: string): string {
  const negative = value.trim().startsWith('-');
  const d = parseDecimal(value.trim().replace(/^-/, ''));
  if (!d) return value;
  const paise =
    d.scale >= 2
      ? (d.units * 2n + pow10(d.scale - 2)) / (2n * pow10(d.scale - 2))
      : d.units * pow10(2 - d.scale);
  return `${negative ? '-' : ''}${formatPaise(paise)}`;
}
