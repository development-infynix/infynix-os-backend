import { randomUUID } from 'node:crypto';
import type { ProposalBlock, ProposalDesign, ProposalPage } from './document.schema.js';

export const DEFAULT_DESIGN: ProposalDesign = { accent: '#017c5f', cover: true, tagline: '', coverKey: null };

type Draft = ProposalBlock extends infer B ? (B extends ProposalBlock ? Pick<B, 'type' | 'data'> : never) : never;

const page = (title: string, blocks: Draft[]): ProposalPage => ({
  id: randomUUID(),
  title,
  hidden: false,
  blocks: blocks.map((b) => ({ ...b, id: randomUUID(), hidden: false }) as ProposalBlock),
});

/** A new proposal's pages (docs/proposals-module.md §3): prompts to write over, never a blank sheet. */
export const starterPages = (customer: string): ProposalPage[] => [
  page('Introduction', [
    { type: 'hero', data: { eyebrow: 'Introduction', heading: 'What we understand', accent: '', subheading: '' } },
    { type: 'richText', data: { text: `Thank you for the opportunity to work with ${customer}.\n\nDescribe what they need, and why it matters to them.` } },
    { type: 'bulletList', data: { title: 'Goals', items: ['First goal', 'Second goal', 'Third goal'], columns: 1 } },
  ]),
  page('Scope', [
    { type: 'hero', data: { eyebrow: 'Scope', heading: 'What we’ll do', accent: '', subheading: '' } },
    {
      type: 'cardGrid',
      data: {
        title: '',
        columns: 2,
        items: [
          { title: 'First deliverable', desc: 'What it is and what they get.' },
          { title: 'Second deliverable', desc: 'What it is and what they get.' },
        ],
      },
    },
  ]),
  page('Timeline', [
    { type: 'hero', data: { eyebrow: 'Timeline', heading: 'How it’ll go', accent: '', subheading: '' } },
    {
      type: 'steps',
      data: {
        title: '',
        items: [
          { title: 'Kick-off', desc: 'Week 1' },
          { title: 'Build', desc: 'Weeks 2–4' },
          { title: 'Launch', desc: 'Week 5' },
        ],
      },
    },
  ]),
  page('Pricing', [
    { type: 'hero', data: { eyebrow: 'Pricing', heading: 'Your investment', accent: '', subheading: '' } },
    { type: 'pricingTable', data: { title: '', groups: [], note: '' } },
  ]),
  page('Next steps', [
    { type: 'hero', data: { eyebrow: 'Next steps', heading: 'Let’s begin', accent: '', subheading: '' } },
    { type: 'bankDetails', data: { title: 'Bank details', accountName: '', accountNumber: '', ifsc: '', bank: '', upi: '' } },
    { type: 'closingStatement', data: { line1: 'We look forward to working with you.', line2: '' } },
  ]),
];
