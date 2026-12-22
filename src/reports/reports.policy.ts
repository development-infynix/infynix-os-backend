import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may use the Reports API. Owners always can; everyone else needs the
 * `reports` menu, so hiding the menu also closes the endpoints. Post reports
 * gates filing; the service checks View staff reports for whose reports show.
 */
@Policy()
export class ReportsPolicy {
  constructor(private readonly access: AccessService) {}

  async use(a: Actor | null): Promise<boolean> {
    return this.has(a, 'reports');
  }

  /** Post reports: file a new report and upload its file. Fixing your own within the edit window needs only the menu. */
  async post(a: Actor | null): Promise<boolean> {
    return this.has(a, 'reports', 'reports.post');
  }

  /** Reports settings: timezone, due time, off days. Off for both roles by default. */
  async settings(a: Actor | null): Promise<boolean> {
    return this.has(a, 'reports', 'reports.settings');
  }

  private async has(a: Actor | null, ...keys: string[]): Promise<boolean> {
    if (a?.user.role === 'owner') return true;
    if (!a) return false;
    const held = new Set(await this.access.keysFor(a.user));
    return keys.every((key) => held.has(key));
  }
}
