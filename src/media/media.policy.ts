import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may open Media and add to it. Which files a person sees is decided in one
 * place, `visibleTo` in media.repository.ts.
 */
@Policy()
export class MediaPolicy {
  constructor(private readonly access: AccessService) {}

  /** The Media menu, or the picker while making a document. */
  async use(a: Actor | null): Promise<boolean> {
    const held = await this.held(a);
    return held === true || held.has('media') || (held.has('proposals') && held.has('proposals.create'));
  }

  async upload(a: Actor | null): Promise<boolean> {
    const held = await this.held(a);
    return held === true || (held.has('proposals') && held.has('proposals.create'));
  }

  /** True for an Owner, who holds everything. */
  private async held(a: Actor | null): Promise<Set<string> | true> {
    if (!a) return new Set();
    return a.user.role === 'owner' || new Set<string>(await this.access.keysFor(a.user));
  }
}
