import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { accessItems, roleAccess, users } from '../db/schema.js';
import type { TenantTx } from '../db/tenant-db.js';
import type { MemberRole } from '../tenancy/tenancy.types.js';
import type { AccessItem } from './access.types.js';
import type { EditableRole } from './permissions.js';

const itemColumns = {
  id: accessItems.id,
  key: accessItems.key,
  label: accessItems.label,
  kind: accessItems.kind,
  parentKey: accessItems.parentKey,
  sortOrder: accessItems.sortOrder,
  isActive: accessItems.isActive,
};

const uuidArray = (ids: string[]) =>
  ids.length
    ? sql`array[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`
    : sql`'{}'::uuid[]`;

/**
 * SQL for permissions. The catalogue is global and read on the owner
 * connection; role permissions are read and written inside a TenantDb
 * transaction, so row-level security keeps each company's roles its own.
 */
@Injectable()
export class AccessRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** Every active permission, menus and actions, in sidebar order. */
  listActive(): Promise<AccessItem[]> {
    return this.db
      .select(itemColumns)
      .from(accessItems)
      .where(eq(accessItems.isActive, true))
      .orderBy(asc(accessItems.sortOrder), asc(accessItems.label));
  }

  /** The keys a role holds in the current company, in sidebar order. */
  keysForRole(tx: TenantTx, role: MemberRole): Promise<string[]> {
    return tx
      .select({ key: accessItems.key })
      .from(roleAccess)
      .innerJoin(accessItems, eq(roleAccess.accessItemId, accessItems.id))
      .where(and(eq(roleAccess.role, role), eq(accessItems.isActive, true)))
      .orderBy(asc(accessItems.sortOrder), asc(accessItems.label))
      .then((rows) => rows.map((row) => row.key));
  }

  /** Each role's keys and how many people hold it, in one query. */
  async roleSummaries(
    tx: TenantTx,
  ): Promise<{ role: MemberRole; keys: string[]; memberCount: number }[]> {
    const result = await tx.execute<{ role: MemberRole; keys: string[]; member_count: number }>(sql`
      select r.role,
             coalesce((
               select array_agg(ai.key order by ai.sort_order, ai.label)
                 from ${roleAccess} ra
                 join ${accessItems} ai on ai.id = ra.access_item_id
                where ra.role = r.role::member_role and ai.is_active
             ), '{}'::text[]) as keys,
             (select count(*)::int from ${users} u where u.role = r.role::member_role) as member_count
        from (values ('owner'), ('manager'), ('staff')) as r(role)
    `);
    return result.rows.map((row) => ({ role: row.role, keys: row.keys, memberCount: row.member_count }));
  }

  /** Makes `itemIds` the role's complete list, in one statement. */
  async replaceForRole(
    tx: TenantTx,
    data: { tenantId: string; role: EditableRole; itemIds: string[]; grantedBy: string },
  ): Promise<void> {
    const ids = uuidArray(data.itemIds);
    await tx.execute(sql`
      with removed as (
        delete from ${roleAccess}
         where role = ${data.role}::member_role and access_item_id <> all(${ids})
        returning 1
      )
      insert into ${roleAccess} (tenant_id, role, access_item_id, granted_by)
      select ${data.tenantId}, ${data.role}::member_role, id, ${data.grantedBy}
        from unnest(${ids}) as id
      on conflict do nothing
    `);
  }
}
