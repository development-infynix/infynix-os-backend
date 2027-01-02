import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may use each part of the Proposals API (docs/proposals-module.md §6).
 * Owners always can. Which documents a person sees is checked by the service:
 * Managers and Staff only those they created or are assigned.
 */
@Policy()
export class ProposalsPolicy {
  constructor(private readonly access: AccessService) {}

  use(a: Actor | null) {
    return this.has(a, 'proposals');
  }

  /** Create, edit, duplicate and delete drafts; pick a customer; upload images. */
  create(a: Actor | null) {
    return this.has(a, 'proposals', 'proposals.create');
  }

  /** Send, revise, and mark accepted or declined. */
  send(a: Actor | null) {
    return this.has(a, 'proposals', 'proposals.send');
  }

  archive(a: Actor | null) {
    return this.has(a, 'proposals', 'proposals.archive');
  }

  /** A deal's own quotes and proposals. */
  deal(a: Actor | null) {
    return this.has(a, 'proposals', 'crm');
  }

  /** Who a document is assigned to. */
  assign(a: Actor | null) {
    return a?.user.role === 'owner';
  }

  private async has(a: Actor | null, ...keys: string[]): Promise<boolean> {
    if (!a) return false;
    if (a.user.role === 'owner') return true;
    const held = new Set(await this.access.keysFor(a.user));
    return keys.every((key) => held.has(key));
  }
}
