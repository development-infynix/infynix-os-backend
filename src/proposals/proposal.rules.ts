import type { ProposalStatus } from '../db/schema.js';

/** What a person can do to a document: `draft` from a sent or declined one is Revise. */
export type StatusTarget = ProposalStatus;

const MOVES: Record<ProposalStatus, readonly ProposalStatus[]> = {
  draft: ['sent'],
  sent: ['accepted', 'declined', 'draft'],
  declined: ['draft'],
  // Accepted is final: start a new document (or duplicate it) for changes.
  accepted: [],
};

export const canMove = (from: ProposalStatus, to: StatusTarget) => MOVES[from].includes(to);

/** The prefix when the organisation hasn't set one: its initials, else its first letters (Infynix → INF). */
export function fallbackPrefix(companyName: string): string {
  const words = companyName.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  const prefix = (words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 3)).slice(0, 6);
  return prefix.length >= 2 ? prefix : 'DOC';
}

/** Where a company's uploaded document images live: the only keys a document may point at. */
export const filePrefix = (tenantId: string) => `tenants/${tenantId}/proposals/`;
