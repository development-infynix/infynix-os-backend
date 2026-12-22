import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantDb } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { AuthUser } from '../users/user.types.js';
import { AccessRepository } from './access.repository.js';
import type { AccessItem, RolesResponse } from './access.types.js';
import { ACTION_NEEDS, isEditableRole, offeredTo, ONLY_FOR_ROLES, type EditableRole } from './permissions.js';

/**
 * Permissions by role (docs/role-permissions.md). Owners are implicit: they
 * hold every active item without rows, so they can never lock themselves out.
 * Managers and staff hold what their role holds in their company.
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly access: AccessRepository,
    private readonly tenantDb: TenantDb,
  ) {}

  /**
   * One read per request: the policy and the service often both ask for the
   * same signed-in user's keys, and they share the user object.
   */
  private readonly perRequest = new WeakMap<AuthUser, Promise<string[]>>();

  /** Every key this person may use, in sidebar order. */
  keysFor(user: AuthUser): Promise<string[]> {
    let keys = this.perRequest.get(user);
    if (!keys) {
      keys = this.loadKeys(user);
      this.perRequest.set(user, keys);
      keys.catch(() => this.perRequest.delete(user));
    }
    return keys;
  }

  private async loadKeys(user: AuthUser): Promise<string[]> {
    if (user.role === 'owner') {
      return (await this.access.listActive()).map((item) => item.key);
    }
    return this.tenantDb.run(user.tenantId, (tx) => this.access.keysForRole(tx, user.role));
  }

  /** The three role cards and the catalogue, for Admin › Users › Roles. */
  async roles(actor: Actor): Promise<RolesResponse> {
    const items = await this.access.listActive();
    const summaries = await this.tenantDb.run(actor.tenant.id, (tx) => this.access.roleSummaries(tx));
    const allKeys = items.map((item) => item.key);
    return {
      items: items.map((item) => ({ ...item, onlyFor: ONLY_FOR_ROLES[item.key] ?? null })),
      roles: summaries.map((summary) =>
        summary.role === 'owner'
          ? { ...summary, keys: allKeys, locked: true }
          : { ...summary, locked: false },
      ),
    };
  }

  /**
   * Makes `keys` the role's complete list. Only Manager and Staff can change;
   * every key must be an active permission, and an action needs its menu.
   */
  async setRole(actor: Actor, role: string, keys: string[]): Promise<RolesResponse> {
    if (!isEditableRole(role)) {
      throw new BadRequestException(
        role === 'owner' ? 'The Owner always has every permission' : `Unknown role: ${role}`,
      );
    }
    const wanted = [...new Set(keys.map((key) => key.trim()).filter(Boolean))];
    const items = await this.access.listActive();
    const chosen = this.validate(items, wanted, role);
    await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.access.replaceForRole(tx, {
        tenantId: actor.tenant.id,
        role,
        itemIds: chosen.map((item) => item.id),
        grantedBy: actor.user.id,
      }),
    );
    return this.roles(actor);
  }

  private validate(items: AccessItem[], keys: string[], role: EditableRole): AccessItem[] {
    const byKey = new Map(items.map((item) => [item.key, item]));
    const unknown = keys.filter((key) => !byKey.has(key));
    if (unknown.length) throw new BadRequestException(`Unknown permission: ${unknown.join(', ')}`);
    const notOffered = keys.filter((key) => !offeredTo(key, role));
    if (notOffered.length) {
      throw new BadRequestException(
        `Not available for this role: ${notOffered.map((key) => byKey.get(key)!.label).join(', ')}`,
      );
    }
    const chosen = keys.map((key) => byKey.get(key)!);
    const held = new Set(keys);
    const orphans = chosen.filter((item) => item.parentKey && !held.has(item.parentKey));
    if (orphans.length) {
      throw new BadRequestException(
        `Turn on the menu first: ${orphans.map((item) => `${item.label} needs ${byKey.get(item.parentKey!)?.label ?? item.parentKey}`).join(', ')}`,
      );
    }
    const unmet = chosen.filter((item) => {
      const need = ACTION_NEEDS[item.key];
      return need !== undefined && !held.has(need);
    });
    if (unmet.length) {
      throw new BadRequestException(
        `Turn on the action it needs first: ${unmet.map((item) => `${item.label} needs ${byKey.get(ACTION_NEEDS[item.key]!)?.label ?? ACTION_NEEDS[item.key]}`).join(', ')}`,
      );
    }
    return chosen;
  }
}
