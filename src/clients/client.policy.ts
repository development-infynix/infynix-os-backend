import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may use each part of the Clients API, from their role's permissions
 * (docs/role-permissions.md). Owners always can; everyone else needs the
 * `clients` menu, plus the action's key for adding, importing and deleting.
 */
@Policy()
export class ClientPolicy {
  constructor(private readonly access: AccessService) {}

  /** List and view clients. */
  use(a: Actor | null) {
    return this.has(a, 'clients');
  }

  /** Add a client with the form. */
  add(a: Actor | null) {
    return this.has(a, 'clients', 'clients.add');
  }

  /** Imports: the Imports tab (list, search, view an import and its client ids), create imports and their chunks. */
  import(a: Actor | null) {
    return this.has(a, 'clients', 'clients.import');
  }

  /**
   * The import routes the CRM's Add deal button also uses (Existing import,
   * Import data): Clients › Imports, or CRM › Add/import deals.
   */
  async importOrAddDeals(a: Actor | null) {
    return (await this.has(a, 'clients', 'clients.import')) || this.has(a, 'crm', 'crm.add');
  }

  /** Delete/edit: delete or edit one client, or delete an import. */
  delete(a: Actor | null) {
    return this.has(a, 'clients', 'clients.delete');
  }

  /** Rename an import: it lives on the Imports tab, so Imports as well as Delete/edit. */
  renameImport(a: Actor | null) {
    return this.has(a, 'clients', 'clients.import', 'clients.delete');
  }

  /** Delete a selection of clients: needs Select actions as well as Delete. */
  deleteSelected(a: Actor | null) {
    return this.has(a, 'clients', 'clients.select', 'clients.delete');
  }

  private async has(a: Actor | null, ...keys: string[]): Promise<boolean> {
    if (!a) return false;
    if (a.user.role === 'owner') return true;
    const held = new Set(await this.access.keysFor(a.user));
    return keys.every((key) => held.has(key));
  }
}
