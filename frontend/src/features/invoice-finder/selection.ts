/**
 * DEC-97: the credit-note quantities and the lines ticked for a calculation sheet are kept in this
 * browser (localStorage), per party, so they survive a filter change, another invoice, a reload or
 * a closed tab until the sheet is generated or the user clears them. Nothing business-critical is
 * stored: the server recomputes every amount when the sheet is generated.
 */

const STORAGE_KEY = 'rms.invoiceFinder.selection.v1';

export type QtyMap = Record<string, string>;

export interface Selection {
  /** party key -> line key -> typed credit-note qty */
  qty: Record<string, QtyMap>;
  /** party key -> ticked line keys */
  ticked: Record<string, string[]>;
}

const EMPTY: Selection = { qty: {}, ticked: {} };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Read the stored selection; anything malformed is ignored (logged, never thrown). */
export function loadSelection(): Selection {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.qty) || !isRecord(parsed.ticked)) return EMPTY;
    const qty: Record<string, QtyMap> = {};
    for (const [party, lines] of Object.entries(parsed.qty)) {
      if (!isRecord(lines)) continue;
      qty[party] = Object.fromEntries(
        Object.entries(lines).filter((e): e is [string, string] => typeof e[1] === 'string'),
      );
    }
    const ticked: Record<string, string[]> = {};
    for (const [party, keys] of Object.entries(parsed.ticked)) {
      if (Array.isArray(keys))
        ticked[party] = keys.filter((k): k is string => typeof k === 'string');
    }
    return { qty, ticked };
  } catch (err) {
    console.error('Invoice Finder: stored selection could not be read', err);
    return EMPTY;
  }
}

export function saveSelection(sel: Selection): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sel));
  } catch (err) {
    // Storage full / disabled: the page keeps working, the selection just is not remembered.
    console.error('Invoice Finder: selection could not be stored', err);
  }
}
