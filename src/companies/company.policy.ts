import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may use each part of the Companies API, from their role's permissions
 * (docs/role-permissions.md, docs/pipeline-module.md Part 7). Owners always can;
 * everyone else needs the `companies` menu, plus the action's key.
 */
@Policy()
export class CompanyPolicy {
  constructor(private readonly access: AccessService) {}

  /** List and view companies. */
  use(a: Actor | null) {
    return this.has(a, 'companies');
  }

  /** Add a company with the form. */
  add(a: Actor | null) {
    return this.has(a, 'companies', 'companies.add');
  }

  /** Imports: the Imports tab (list, view, rename) and running an import. */
  import(a: Actor | null) {
    return this.has(a, 'companies', 'companies.import');
  }

  /**
   * The import routes the Pipeline page's Add opportunity menu also uses
   * (Existing import, Import data): Companies › Imports, or Pipeline › Add/import deals.
   */
  async importOrAddDeals(a: Actor | null) {
    return (await this.has(a, 'companies', 'companies.import')) || this.has(a, 'crm', 'crm.add');
  }

  /** Rename an import: on the Imports tab, so Imports as well as Delete/edit. */
  renameImport(a: Actor | null) {
    return this.has(a, 'companies', 'companies.import', 'companies.delete');
  }

  /** Edit or delete one company, or delete an import. */
  delete(a: Actor | null) {
    return this.has(a, 'companies', 'companies.delete');
  }

  /** Delete a selection: needs Select actions as well as Delete/edit. */
  deleteSelected(a: Actor | null) {
    return this.has(a, 'companies', 'companies.select', 'companies.delete');
  }

  private async has(a: Actor | null, ...keys: string[]): Promise<boolean> {
    if (!a) return false;
    if (a.user.role === 'owner') return true;
    const held = new Set(await this.access.keysFor(a.user));
    return keys.every((key) => held.has(key));
  }
}
