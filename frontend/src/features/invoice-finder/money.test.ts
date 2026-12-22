import { describe, expect, it } from 'vitest';

import {
  amountPaise,
  gstPaise,
  exceeds,
  formatPaise,
  formatQty,
  formatRate,
  parseDecimal,
  parseQty,
} from './money';

describe('invoice finder money (DEC-93)', () => {
  it('calculates the user example exactly: 25 x 87.22 = 2,180.50', () => {
    const paise = amountPaise(25n, '87.22');
    expect(paise).toBe(218050n);
    expect(formatPaise(paise ?? 0n)).toBe('₹2,180.50');
  });

  it('has no floating point drift', () => {
    // 0.1 + 0.2 style traps: 3 x 0.1 = 0.30 exactly; 7 x 1.15 = 8.05 (float gives 8.049999…)
    expect(amountPaise(3n, '0.1')).toBe(30n);
    expect(amountPaise(7n, '1.15')).toBe(805n);
    expect(amountPaise(1000n, '185.024')).toBe(18502400n);
  });

  it('rounds half-up to the paisa only at the end', () => {
    expect(amountPaise(1n, '185.024')).toBe(18502n); // 185.024 -> 185.02
    expect(amountPaise(1n, '185.025')).toBe(18503n); // .5 paisa rounds up
    expect(amountPaise(54n, '16.5170370')).toBe(89192n); // 891.9199980 -> 891.92
    expect(amountPaise(45000n, '2500')).toBe(11250000000n);
    expect(formatPaise(11250000000n)).toBe('₹11,25,00,000.00');
  });

  it('applies a line discount only when asked (net amount)', () => {
    expect(amountPaise(1200n, '115', '15')).toBe(11730000n); // 1200 x 97.75
    expect(amountPaise(54n, '19.9', '17')).toBe(89192n); // 891.918 -> 891.92
    expect(amountPaise(1n, '100', '0')).toBe(10000n);
  });

  it('never calculates without a valid rate', () => {
    expect(amountPaise(5n, null)).toBeNull();
    expect(amountPaise(5n, '')).toBeNull();
    expect(amountPaise(5n, 'abc')).toBeNull();
    expect(amountPaise(5n, '-1')).toBeNull();
  });

  it('accepts only whole, non-negative quantities', () => {
    expect(parseQty('')).toEqual({ kind: 'empty' });
    expect(parseQty('  ')).toEqual({ kind: 'empty' });
    expect(parseQty('25')).toEqual({ kind: 'ok', qty: 25n });
    expect(parseQty('025')).toEqual({ kind: 'ok', qty: 25n });
    expect(parseQty('0')).toEqual({ kind: 'ok', qty: 0n });
    for (const bad of ['-1', '2.5', '1e3', 'abc', '12a', '1,000', '1234567890']) {
      expect(parseQty(bad)).toEqual({ kind: 'invalid' });
    }
  });

  it('compares with the invoice quantity exactly', () => {
    expect(exceeds(501n, '500')).toBe(true);
    expect(exceeds(500n, '500')).toBe(false);
    expect(exceeds(13n, '12.5')).toBe(true);
    expect(exceeds(12n, '12.5')).toBe(false);
  });

  it('formats source figures without losing decimals', () => {
    expect(formatRate('87.22')).toBe('₹87.22');
    expect(formatRate('139')).toBe('₹139.00');
    expect(formatRate('185.024')).toBe('₹185.024');
    expect(formatRate('1500.5')).toBe('₹1,500.50');
    expect(formatQty('45000')).toBe('45,000');
    expect(formatQty('12.5')).toBe('12.5');
    expect(parseDecimal('16.5170370')).toEqual({ units: 165170370n, scale: 7 });
  });

  it('adds GST on the taxable amount, rounded half-up to the paisa', () => {
    expect(gstPaise(218050n, '18')).toBe(39249n); // 2,180.50 x 18% = 392.49
    expect(gstPaise(218050n, '5')).toBe(10903n); // 109.025 -> 109.03
    expect(gstPaise(100n, '12')).toBe(12n);
    expect(gstPaise(100n, '0')).toBe(0n);
    expect(gstPaise(100n, null)).toBeNull();
  });
});
