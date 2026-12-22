import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may use each part of the CRM API, from their role's permissions
 * (docs/role-permissions.md). Owners always can. Everyone else needs the
 * `crm` menu, plus the action's own key; the Actions-tab cards also need
 * `crm.actions`. Hiding a button therefore also closes its endpoint.
 */
@Policy()
export class CrmPolicy {
  constructor(private readonly access: AccessService) {}

  /** The board, search, opening and dragging deals, adding deals. */
  use(a: Actor | null) {
    return this.has(a, 'crm');
  }

  /** Create, rename and delete pipelines (Actions › Manage pipeline). */
  pipelines(a: Actor | null) {
    return this.has(a, 'crm', 'crm.actions', 'crm.pipelines');
  }

  /** Add, rename, reorder and delete stages (Actions › Manage stages). */
  stages(a: Actor | null) {
    return this.has(a, 'crm', 'crm.actions', 'crm.stages');
  }

  /** The Assign deals drawer, its tools and access list, and a deal's owner. */
  assign(a: Actor | null) {
    return this.has(a, 'crm', 'crm.actions', 'crm.assign');
  }

  /** Move and add deals to other pipelines, from Actions, Select or a card. */
  transfer(a: Actor | null) {
    return this.has(a, 'crm', 'crm.actions', 'crm.transfer');
  }

  /** Delete deals: one from its card, or a selection. */
  delete(a: Actor | null) {
    return this.has(a, 'crm', 'crm.delete');
  }

  /** Add/import deals: one deal from the form, or clients in bulk (Existing import, Import data, Clients › CRM). */
  add(a: Actor | null) {
    return this.has(a, 'crm', 'crm.add');
  }

  private async has(a: Actor | null, ...keys: string[]): Promise<boolean> {
    if (!a) return false;
    if (a.user.role === 'owner') return true;
    const held = new Set(await this.access.keysFor(a.user));
    return keys.every((key) => held.has(key));
  }
}
