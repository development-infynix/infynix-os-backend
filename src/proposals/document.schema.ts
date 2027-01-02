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

const fontKey = z.enum(['figtree', 'montserrat', 'space-grotesk', 'oswald', 'playfair', 'lora', 'cormorant', 'caveat']);

/** One type's fields; `data` keeps its shape so the editor and renderer stay simple. */
const block = <T extends string, S extends z.ZodRawShape>(type: T, data: S) =>
  z.object({
    id,
    type: z.literal(type),
    hidden: z.boolean().default(false),
    /** Its font, text size in percent, and alignment; absent = as designed. */
    font: fontKey.optional(),
    scale: z.number().int().min(60).max(200).optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
    data: z.object(data),
  });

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
  /** The document's signature and seal. With one of these, the closing block no longer shows them. */
  block('signature', {}),
]);
export type ProposalBlock = z.infer<typeof blockSchema>;

export const pageSchema = z.object({
  id,
  title: text(120),
  hidden: z.boolean().default(false),
  blocks: z.array(blockSchema).max(40),
});
export type ProposalPage = z.infer<typeof pageSchema>;

const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
/** A colour, or the document's accent, or what reads best on the accent. */
const colour = z.union([z.enum(['accent', 'onAccent']), hex]);

/** Where an element is on the page, in mm from its top left. */
const placed = {
  id,
  x: z.number().min(-600).max(210),
  y: z.number().min(-900).max(297),
  w: z.number().min(0.2).max(600),
  /** Text ignores it: text is as high as its words. */
  h: z.number().min(0.2).max(900),
  opacity: z.number().int().min(0).max(100),
  locked: z.boolean(),
  hidden: z.boolean(),
};

export const coverElementSchema = z.discriminatedUnion('type', [
  z.object({
    ...placed,
    type: z.literal('text'),
    /** Shows this part of the document instead of `text`, so the two can't disagree. */
    field: z.enum(['title', 'customer', 'number', 'date', 'validUntil', 'company']).nullable(),
    text: text(3000),
    font: fontKey,
    size: z.number().min(6).max(200),
    bold: z.boolean(),
    italic: z.boolean(),
    uppercase: z.boolean(),
    align: z.enum(['left', 'center', 'right']),
    color: colour,
    lineHeight: z.number().min(0.8).max(3),
    /** Between letters, in em. */
    spacing: z.number().min(-0.1).max(1),
  }),
  z.object({
    ...placed,
    type: z.literal('image'),
    /** `logo` is the company's current one; `signature` and `seal` are the ones chosen for this document. Only `media` has a key. */
    source: z.enum(['logo', 'media', 'signature', 'seal']),
    key: fileKey,
    fit: z.enum(['cover', 'contain']),
    radius: z.number().min(0).max(150),
  }),
  z.object({ ...placed, type: z.literal('shape'), shape: z.enum(['rect', 'ellipse']), color: colour, radius: z.number().min(0).max(150) }),
]);
export type CoverElement = z.infer<typeof coverElementSchema>;

export const canvasSchema = z.object({
  background: z.object({
    color: colour,
    key: fileKey,
    /** Over the image, so text on it can be read. */
    overlay: colour,
    overlayOpacity: z.number().int().min(0).max(100),
    /** From nothing at the top to full at the bottom. */
    overlayFade: z.boolean(),
  }),
  /** Back to front. */
  elements: z.array(coverElementSchema).max(60, 'A cover has at most 60 blocks.'),
});
export type CoverCanvas = z.infer<typeof canvasSchema>;

export const designSchema = z.object({
  accent: hex.default('#017c5f'),
  /** The Content pages' font, for blocks without their own. */
  font: fontKey.optional(),
  /** A cover page before the others, with the title and the customer. */
  cover: z.boolean().default(true),
  /** The cover's elements. Absent on versions sent before it existed: they use `tagline` and `coverKey`. */
  canvas: canvasSchema.optional(),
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
  const { coverKey, canvas } = doc.design;
  if (coverKey) keys.push(coverKey);
  if (canvas?.background.key) keys.push(canvas.background.key);
  for (const element of canvas?.elements ?? []) {
    if (element.type === 'image' && element.source === 'media' && element.key) keys.push(element.key);
  }
  return [...new Set(keys)];
}
