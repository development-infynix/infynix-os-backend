import { z } from 'zod';
import { RECURRENCES } from './pricing.js';

/**
 * What a quote or proposal is made of, checked on every save
 * (docs/proposals-module.md §3). Unknown fields are dropped; a wrong one
 * refuses the whole save, so a broken document is never stored.
 */

const text = (max: number) => z.string().trim().max(max);
const id = z.string().min(1).max(40);
/** At most 2 decimals. */
const twoDecimals = (max: number) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Use at most 2 decimals.');

export const itemSchema = z.object({
  id,
  name: text(200),
  description: text(2000),
  /** Joins the item to price boxes and pricing tables in a proposal; blank = no group. */
  group: text(100),
  qty: twoDecimals(99_999.99),
  unitPrice: twoDecimals(99_999_999.99),
  discountPct: twoDecimals(100),
  taxPct: twoDecimals(100),
  recurrence: z.enum(RECURRENCES),
});
export type ProposalItem = z.infer<typeof itemSchema>;

export const buyerSchema = z.object({
  name: text(160).min(1, 'Enter the customer’s name.'),
  contact: text(160),
  email: text(254),
  phone: text(50),
  address: text(500),
  gstin: text(15).toUpperCase(),
  stateCode: z.string().regex(/^(\d{2})?$/, 'Choose a state from the list.'),
});
export type ProposalBuyer = z.infer<typeof buyerSchema>;

const pair = z.object({ title: text(200), desc: text(1000) });
const pairs = z.array(pair).max(24);
const fileKey = z.string().max(300).nullable();

/** One type's fields; `data` keeps its shape so the editor and renderer stay simple. */
const block = <T extends string, S extends z.ZodRawShape>(type: T, data: S) =>
  z.object({ id, type: z.literal(type), hidden: z.boolean().default(false), data: z.object(data) });

export const blockSchema = z.discriminatedUnion('type', [
  block('hero', { eyebrow: text(120), heading: text(200), accent: text(200), subheading: text(500) }),
  block('richText', { text: text(8000) }),
  block('bulletList', { title: text(200), items: z.array(text(500)).max(40), columns: z.union([z.literal(1), z.literal(2)]) }),
  block('cardGrid', { title: text(200), items: pairs, columns: z.union([z.literal(2), z.literal(3)]) }),
  block('steps', { title: text(200), items: pairs }),
  block('keyValueTable', { title: text(200), rows: z.array(z.object({ label: text(200), value: text(500) })).max(40) }),
  block('callout', { text: text(1000) }),
  block('priceBox', { label: text(200), note: text(500), group: text(100) }),
  block('pricingTable', { title: text(200), groups: z.array(text(100)).max(50), note: text(1000) }),
  block('bankDetails', { title: text(200), accountName: text(160), accountNumber: text(40), ifsc: text(20), bank: text(160), upi: text(100) }),
  block('image', { key: fileKey, caption: text(300), heightMm: z.number().int().min(20).max(240), fit: z.enum(['cover', 'contain']) }),
  block('divider', { spacingMm: z.number().int().min(0).max(40), line: z.boolean() }),
  block('closingStatement', { line1: text(300), line2: text(300) }),
]);
export type ProposalBlock = z.infer<typeof blockSchema>;

export const pageSchema = z.object({
  id,
  title: text(120),
  hidden: z.boolean().default(false),
  blocks: z.array(blockSchema).max(40),
});
export type ProposalPage = z.infer<typeof pageSchema>;

export const designSchema = z.object({
  accent: z.string().regex(/^#[0-9a-f]{6}$/i).default('#017c5f'),
  /** A cover page before the others, with the title and the customer. */
  cover: z.boolean().default(true),
  tagline: text(300).default(''),
  coverKey: fileKey.default(null),
});
export type ProposalDesign = z.infer<typeof designSchema>;

/** The whole editable document, sent on every save, with the revision it was made from. */
export const saveSchema = z.object({
  revision: z.number().int().min(1),
  title: text(160).min(1, 'Give it a title.'),
  buyer: buyerSchema,
  validUntil: z.iso.date('Pick a valid date.').nullable(),
  items: z.array(itemSchema).max(200, 'A document has at most 200 items.'),
  notes: text(5000),
  terms: text(5000),
  sealId: z.uuid().nullable(),
  signatureId: z.uuid().nullable(),
  pages: z.array(pageSchema).max(40, 'A proposal has at most 40 pages.'),
  design: designSchema,
});
export type SaveProposal = z.infer<typeof saveSchema>;

/** Every uploaded file a document points at. */
export function fileKeys(doc: { pages: ProposalPage[]; design: ProposalDesign }): string[] {
  const keys = doc.pages.flatMap((page) =>
    page.blocks.flatMap((b) => (b.type === 'image' && b.data.key ? [b.data.key] : [])),
  );
  if (doc.design.coverKey) keys.push(doc.design.coverKey);
  return [...new Set(keys)];
}
