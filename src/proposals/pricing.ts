/**
 * Quote and proposal arithmetic (docs/proposals-module.md §4). Rupees go in and
 * out with 2 decimals; inside everything is whole paise in BigInt, rounded
 * half-up at each step, so the lines shown always add up to the total shown.
 * Mirrored in the frontend's `proposals/pricing.ts`: keep the two the same.
 */

export const RECURRENCES = ['one_time', 'monthly', 'quarterly', 'yearly'] as const;
export type Recurrence = (typeof RECURRENCES)[number];

/** No GST (the seller has no GSTIN), CGST + SGST (same state), or IGST (another state). */
export type TaxMode = 'none' | 'cgst_sgst' | 'igst';

export interface PricedItem {
  qty: number;
  unitPrice: number;
  discountPct: number;
  taxPct: number;
  recurrence: Recurrence;
}

export interface LineTotals {
  gross: string;
  discount: string;
  taxable: string;
  tax: string;
  total: string;
}

export interface DocumentTotals {
  lines: LineTotals[];
  gross: string;
  discount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  tax: string;
  /** What's due once, tax included. */
  oneOff: string;
  /** One period of each recurring item, tax included, by how often it repeats. */
  recurring: { recurrence: Exclude<Recurrence, 'one_time'>; total: string }[];
  recurringTotal: string;
  total: string;
}

/** The most a document can total: numeric(12,2). */
export const MAX_TOTAL = '9999999999.99';

const hundredths = (value: number) => BigInt(Math.round(value * 100));
const divRound = (value: bigint, by: bigint) => (value * 2n + by) / (by * 2n);
const money = (paise: bigint) => `${paise / 100n}.${String(paise % 100n).padStart(2, '0')}`;

/**
 * Same state → CGST + SGST; another state → IGST. An unknown buyer state
 * counts as the seller's own (GST's place of supply when there's no address).
 */
export function taxModeFor(seller: { gstin: string | null; stateCode: string }, buyerState: string | null): TaxMode {
  if (!seller.gstin) return 'none';
  return !buyerState || buyerState === seller.stateCode ? 'cgst_sgst' : 'igst';
}

export function priceDocument(items: readonly PricedItem[], mode: TaxMode): DocumentTotals {
  const sum = { gross: 0n, discount: 0n, taxable: 0n, half: 0n, igst: 0n, total: 0n };
  const by: Record<Recurrence, bigint> = { one_time: 0n, monthly: 0n, quarterly: 0n, yearly: 0n };
  const lines = items.map((item): LineTotals => {
    const gross = divRound(hundredths(item.qty) * hundredths(item.unitPrice), 100n);
    const discount = divRound(gross * hundredths(item.discountPct), 10_000n);
    const taxable = gross - discount;
    const rate = hundredths(item.taxPct);
    // CGST and SGST are each half the rate, rounded alike, so the two always match.
    const half = mode === 'cgst_sgst' ? divRound(taxable * rate, 20_000n) : 0n;
    const igst = mode === 'igst' ? divRound(taxable * rate, 10_000n) : 0n;
    const tax = half * 2n + igst;
    const total = taxable + tax;
    sum.gross += gross;
    sum.discount += discount;
    sum.taxable += taxable;
    sum.half += half;
    sum.igst += igst;
    sum.total += total;
    by[item.recurrence] += total;
    return { gross: money(gross), discount: money(discount), taxable: money(taxable), tax: money(tax), total: money(total) };
  });
  const repeats = (['monthly', 'quarterly', 'yearly'] as const).filter((r) => items.some((i) => i.recurrence === r));
  return {
    lines,
    gross: money(sum.gross),
    discount: money(sum.discount),
    taxable: money(sum.taxable),
    cgst: money(sum.half),
    sgst: money(sum.half),
    igst: money(sum.igst),
    tax: money(sum.half * 2n + sum.igst),
    oneOff: money(by.one_time),
    recurring: repeats.map((recurrence) => ({ recurrence, total: money(by[recurrence]) })),
    recurringTotal: money(sum.total - by.one_time),
    total: money(sum.total),
  };
}

/** Whether a total fits the database column. */
export const totalFits = (total: string) => BigInt(total.replace('.', '')) <= BigInt(MAX_TOTAL.replace('.', ''));
