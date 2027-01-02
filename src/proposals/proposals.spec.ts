import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { gstinCheckChar } from '../organisation/organisation.rules.js';
import { taxDetails } from '../organisation/tax-details.js';
import { blankCanvas, withCanvas } from './cover-canvas.js';
import { fileKeys, saveSchema } from './document.schema.js';
import { priceDocument, taxModeFor, totalFits, type PricedItem } from './pricing.js';
import { canMove, fallbackPrefix } from './proposal.rules.js';
import { DEFAULT_DESIGN, starterPages } from './starter-pages.js';

const item = (over: Partial<PricedItem> = {}): PricedItem => ({
  qty: 1,
  unitPrice: 100,
  discountPct: 0,
  taxPct: 18,
  recurrence: 'one_time',
  ...over,
});

describe('pricing', () => {
  it('splits GST in the same state and charges IGST in another', () => {
    const items = [item({ qty: 2, unitPrice: 1500.5, discountPct: 10 })];
    expect(priceDocument(items, 'cgst_sgst')).toMatchObject({
      gross: '3001.00', discount: '300.10', taxable: '2700.90', cgst: '243.08', sgst: '243.08', igst: '0.00', tax: '486.16', total: '3187.06',
    });
    expect(priceDocument(items, 'igst')).toMatchObject({ cgst: '0.00', igst: '486.16', total: '3187.06' });
    expect(priceDocument(items, 'none')).toMatchObject({ tax: '0.00', total: '2700.90' });
  });

  it('keeps CGST and SGST equal when the tax is an odd number of paise', () => {
    // 0.25 × 18% = 0.045: each half is 0.0225 → 0.02, never 0.02 + 0.03.
    const t = priceDocument([item({ unitPrice: 0.25 })], 'cgst_sgst');
    expect(t.cgst).toBe(t.sgst);
    expect(t.total).toBe('0.29');
  });

  it('adds lines up to the total exactly, where floating point would drift', () => {
    const items = Array.from({ length: 30 }, () => item({ qty: 1.1, unitPrice: 0.1, taxPct: 0 }));
    const t = priceDocument(items, 'igst');
    expect(t.lines[0].total).toBe('0.11');
    expect(t.total).toBe('3.30');
  });

  it('separates one-off from recurring', () => {
    const t = priceDocument([item({ taxPct: 0 }), item({ taxPct: 0, unitPrice: 50, recurrence: 'monthly' }), item({ taxPct: 0, unitPrice: 7, recurrence: 'yearly' })], 'none');
    expect(t.oneOff).toBe('100.00');
    expect(t.recurring).toEqual([{ recurrence: 'monthly', total: '50.00' }, { recurrence: 'yearly', total: '7.00' }]);
    expect(t.recurringTotal).toBe('57.00');
    expect(t.total).toBe('157.00');
  });

  it('handles the largest line without losing paise, and refuses totals the column can’t hold', () => {
    const t = priceDocument([item({ qty: 99_999.99, unitPrice: 99_999_999.99, taxPct: 0 })], 'none');
    expect(t.total).toBe('9999998999000.00');
    expect(totalFits(t.total)).toBe(false);
    expect(totalFits('9999999999.99')).toBe(true);
  });

  it('charges no GST without a GSTIN, and takes an unknown state as the seller’s', () => {
    expect(taxModeFor({ gstin: null, stateCode: '32' }, '29')).toBe('none');
    expect(taxModeFor({ gstin: 'x', stateCode: '32' }, '29')).toBe('igst');
    expect(taxModeFor({ gstin: 'x', stateCode: '32' }, '32')).toBe('cgst_sgst');
    expect(taxModeFor({ gstin: 'x', stateCode: '32' }, null)).toBe('cgst_sgst');
  });
});

describe('document rules', () => {
  const body = {
    revision: 1, title: 'Website', validUntil: '2027-02-01', items: [], notes: '', terms: '', sealId: null, signatureId: null,
    buyer: { name: 'Acme', contact: '', email: '', phone: '', address: '', gstin: '', stateCode: '' },
    pages: starterPages('Acme'), design: DEFAULT_DESIGN,
  };

  it('accepts the starter pages', () => {
    expect(saveSchema.safeParse(body).error?.issues).toBeUndefined();
  });

  it('refuses unknown blocks, more than 2 decimals, negative amounts and impossible dates', () => {
    const bad = (over: object) => saveSchema.safeParse({ ...body, ...over }).success;
    const line = { id: 'a', name: 'x', description: '', group: '', ...item() };
    expect(bad({ items: [line] })).toBe(true);
    expect(bad({ items: [{ ...line, unitPrice: 1.005 }] })).toBe(false);
    expect(bad({ items: [{ ...line, qty: -1 }] })).toBe(false);
    expect(bad({ validUntil: '2027-02-31' })).toBe(false);
    expect(bad({ pages: [{ id: 'p', title: '', blocks: [{ id: 'b', type: 'script', data: {} }] }] })).toBe(false);
  });

  it('finds every file a document points at, once', () => {
    const image = (key: string | null) => ({ id: 'b', type: 'image' as const, hidden: false, data: { key, caption: '', heightMm: 80, fit: 'cover' as const } });
    expect(fileKeys({ design: { ...DEFAULT_DESIGN, coverKey: 'c' }, pages: [{ id: 'p', title: '', hidden: false, blocks: [image('a'), image('a'), image(null)] }] })).toEqual(['a', 'c']);
  });

  it('accepts a blank cover and a designed one, and refuses a cover it can’t draw', () => {
    const save = (canvas: unknown) => saveSchema.safeParse({ ...body, design: { ...DEFAULT_DESIGN, canvas } }).success;
    const cover = withCanvas(DEFAULT_DESIGN, 'Website').canvas!;
    const [shape, , words] = cover.elements;
    expect(save(cover)).toBe(true);
    expect(save(blankCanvas())).toBe(true);
    expect(save({ ...cover, elements: [{ ...words, font: 'papyrus' }] })).toBe(false);
    expect(save({ ...cover, elements: [{ ...words, size: 2 }] })).toBe(false);
    expect(save({ ...cover, elements: [{ ...shape, color: 'url(x)' }] })).toBe(false);
    expect(save({ ...cover, elements: Array.from({ length: 61 }, () => shape) })).toBe(false);
  });

  it('takes a signature as an element, and a font on a block', () => {
    const block = { id: 'b', type: 'signature', hidden: false, font: 'lora', data: {} };
    const page = { id: 'p', title: '', hidden: false, blocks: [block] };
    const sign = { ...withCanvas(DEFAULT_DESIGN, 'Website').canvas!.elements[1], source: 'signature' };
    const design = { ...DEFAULT_DESIGN, canvas: { ...blankCanvas(), elements: [sign] } };
    const parsed = saveSchema.parse({ ...body, pages: [page], design });
    expect(parsed.pages[0].blocks[0]).toEqual(block);
    expect(parsed.design.canvas!.elements[0]).toMatchObject({ source: 'signature' });
    expect(saveSchema.safeParse({ ...body, pages: [{ ...page, blocks: [{ ...block, font: 'papyrus' }] }] }).success).toBe(false);
  });

  it('opens an older cover as elements, keeping its words and image, and leaves a canvas alone', () => {
    const made = withCanvas({ ...DEFAULT_DESIGN, tagline: 'For the new shop', coverKey: 'c' }, 'Website');
    expect(saveSchema.safeParse({ ...body, design: made }).success).toBe(true);
    expect(fileKeys({ design: made, pages: [] })).toEqual(['c']);
    expect(made.canvas!.elements.some((e) => e.type === 'text' && e.text === 'For the new shop')).toBe(true);
    expect(withCanvas(made, 'Website')).toBe(made);
  });

  it('allows only the agreed status changes', () => {
    expect(canMove('draft', 'sent')).toBe(true);
    expect(canMove('draft', 'accepted')).toBe(false);
    expect(canMove('sent', 'draft')).toBe(true);
    expect(canMove('accepted', 'draft')).toBe(false);
  });

  it('makes a prefix from the company name when none is set', () => {
    expect(fallbackPrefix('Infynix')).toBe('INF');
    expect(fallbackPrefix('Explore Wings')).toBe('EW');
    expect(fallbackPrefix('é')).toBe('DOC');
  });
});

describe('customer tax details', () => {
  const gstin = (state: string) => `${state}ABCDE1234F1Z`.replace(/$/, '') + gstinCheckChar(`${state}ABCDE1234F1Z`);

  it('takes the state from the GSTIN, keeps what isn’t sent and clears blanks', () => {
    expect(taxDetails({ gstin: gstin('29') })).toEqual({ gstin: gstin('29'), stateCode: '29' });
    expect(taxDetails({}, { gstin: gstin('29'), stateCode: '29' })).toEqual({ gstin: gstin('29'), stateCode: '29' });
    expect(taxDetails({ gstin: gstin('32') }, { gstin: gstin('29'), stateCode: '29' }).stateCode).toBe('32');
    expect(taxDetails({ gstin: '', stateCode: '' }, { gstin: gstin('29'), stateCode: '29' })).toEqual({ gstin: null, stateCode: null });
  });

  it('refuses a GSTIN from another state, a typo and an unknown state', () => {
    expect(() => taxDetails({ gstin: gstin('29'), stateCode: '32' })).toThrow(BadRequestException);
    expect(() => taxDetails({ gstin: '29ABCDE1234F1Z!' })).toThrow(BadRequestException);
    expect(() => taxDetails({ stateCode: '99' })).toThrow(BadRequestException);
  });
});
