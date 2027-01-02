import { randomUUID } from 'node:crypto';
import type { CoverCanvas, CoverElement, ProposalDesign } from './document.schema.js';

/** The cover's elements are free: each has its place in mm on the A4 page (docs/cover-studio-and-media-plan.md §2). */

type Text = Extract<CoverElement, { type: 'text' }>;

const base = (x: number, y: number, w: number, h: number) => ({ id: randomUUID(), x, y, w, h, opacity: 100, locked: false, hidden: false });

const text = (x: number, y: number, w: number, over: Partial<Text>): Text => ({
  ...base(x, y, w, 10),
  type: 'text', field: null, text: '', font: 'figtree', size: 12, bold: false, italic: false, uppercase: false,
  align: 'left', color: 'onAccent', lineHeight: 1.4, spacing: 0,
  ...over,
});

const image = (x: number, y: number, w: number, h: number, over: { source: 'logo' | 'media'; key: string | null; fit: 'cover' | 'contain' }): CoverElement => ({
  ...base(x, y, w, h), type: 'image', radius: 0, ...over,
});

/** Locked, so dragging the words on it never moves it by accident. */
const panel = (y: number): CoverElement => ({ ...base(0, y, 210, 297 - y), locked: true, type: 'shape', shape: 'rect', color: 'accent', radius: 0 });
const logo = () => image(16, 8, 70, 16, { source: 'logo', key: null, fit: 'contain' });
const canvas = (elements: CoverElement[]): CoverCanvas => ({
  background: { color: '#ffffff', key: null, overlay: '#000000', overlayOpacity: 0, overlayFade: false },
  elements,
});

/** A new proposal's cover: the logo, a small line and the title on a colour panel. All of it can be changed or deleted. */
export const starterCanvas = (): CoverCanvas =>
  canvas([
    panel(32),
    logo(),
    text(16, 50, 178, { text: 'Proposal', size: 14, bold: true }),
    text(16, 60, 178, { field: 'title', size: 40, bold: true, lineHeight: 1.1, spacing: -0.02 }),
  ]);

/** The fixed cover that came before the canvas, as elements: where its words, colour and image were. */
function classicCanvas(design: ProposalDesign, title: string): CoverCanvas {
  const top = design.coverKey ? 142 : 32;
  // About 30 letters fit on a line of the title, 12.4 mm high.
  const afterTitle = top + 25 + Math.ceil(Math.max(1, title.length) / 30) * 12.4;
  return canvas([
    panel(top),
    logo(),
    ...(design.coverKey ? [image(0, 32, 210, 110, { source: 'media', key: design.coverKey, fit: 'cover' })] : []),
    text(16, top + 16, 178, { text: 'Proposal', size: 11, bold: true }),
    text(16, top + 25, 178, { field: 'title', size: 32, bold: true, lineHeight: 1.1, spacing: -0.02 }),
    ...(design.tagline ? [text(16, afterTitle + 5, 130, { text: design.tagline, size: 13 })] : []),
    text(16, 261, 100, { text: 'Prepared for', size: 9 }),
    text(16, 266, 110, { field: 'customer', size: 14, bold: true }),
    text(134, 264, 60, { field: 'number', size: 9, bold: true, align: 'right' }),
    text(134, 269, 60, { field: 'date', size: 9, align: 'right' }),
    text(134, 274, 60, { field: 'validUntil', size: 9, align: 'right' }),
  ]);
}

/** A draft made before the canvas opens with its cover as elements. What was already sent is never touched. */
export const withCanvas = (design: ProposalDesign, title: string): ProposalDesign =>
  design.canvas ? design : { ...design, tagline: '', coverKey: null, canvas: classicCanvas(design, title) };
