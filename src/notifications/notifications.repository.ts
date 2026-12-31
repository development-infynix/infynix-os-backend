import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { TenantTx } from '../db/tenant-db.js';
import type { NotificationKind } from '../db/schema.js';
import { insertFailedNotices, type AvailableSwitch } from './notifications.sql.js';

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  link: string | null;
  itemCount: number;
  actorId: string | null;
  actorName: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationsPage {
  items: NotificationView[];
  total: number;
  unreadCount: number;
}

const uuidArray = (ids: readonly string[]) =>
  sql`array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;

/** One person's inbox, and the company's switches. Every inbox query names the person: RLS only limits the company. */
@Injectable()
export class NotificationsRepository {
  /**
   * A page of the inbox, newest first, with its total and the unread count,
   * after adding the reader's missing "failed" notices, in one statement. The
   * table doesn't show rows this statement inserts, so they're unioned in.
   */
  async page(tx: TenantTx, userId: string, page: number, limit: number, unreadOnly: boolean): Promise<NotificationsPage> {
    const result = await tx.execute<NotificationsPage>(sql`
      with failed as (${insertFailedNotices(userId)} returning *),
      inbox as (
        select * from notifications where user_id = ${userId}::uuid and dismissed_at is null
        union all
        select * from failed
      ),
      shown as (select * from inbox where ${unreadOnly ? sql`read_at is null` : sql`true`})
      select (select count(*) from shown)::int as total,
             (select count(*) from inbox where read_at is null)::int as "unreadCount",
             coalesce((
               select json_agg(json_build_object(
                        'id', p.id, 'kind', p.kind, 'title', p.title, 'body', p.body, 'link', p.link,
                        'itemCount', p.item_count, 'actorId', p.actor_id, 'actorName', a.full_name,
                        'entityType', p.entity_type, 'entityId', p.entity_id,
                        'readAt', p.read_at, 'createdAt', p.created_at)
                      order by p.created_at desc, p.id desc)
                 from (select * from shown order by created_at desc, id desc
                        limit ${limit} offset ${(page - 1) * limit}) p
                 left join users a on a.id = p.actor_id
             ), '[]'::json) as items`);
    return result.rows[0];
  }

  /** Marks the given ones read, or every unread one with null. Returns how many matched. */
  async markRead(tx: TenantTx, userId: string, ids: readonly string[] | null): Promise<number> {
    const which: SQL = ids === null ? sql`read_at is null` : sql`id = any(${uuidArray(ids)})`;
    const result = await tx.execute<{ id: string }>(sql`
      update notifications set read_at = coalesce(read_at, now())
       where user_id = ${userId}::uuid and dismissed_at is null and ${which}
      returning id`);
    return result.rows.length;
  }

  /** Hides one from its owner's inbox. False when it isn't theirs. */
  async dismiss(tx: TenantTx, userId: string, id: string): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      update notifications set dismissed_at = coalesce(dismissed_at, now()), read_at = coalesce(read_at, now())
       where user_id = ${userId}::uuid and id = ${id}::uuid
      returning id`);
    return result.rows.length > 0;
  }

  /** The switches the Owner has touched; the rest are on. */
  async switches(tx: TenantTx): Promise<{ key: NotificationKind; enabled: boolean }[]> {
    const result = await tx.execute<{ key: NotificationKind; enabled: boolean }>(
      sql`select key, enabled from notification_switches`,
    );
    return result.rows;
  }

  /** Saves a switch. Nothing is written when it's already that way, so `updated_at` marks real changes. */
  async setSwitch(tx: TenantTx, tenantId: string, userId: string, key: AvailableSwitch, enabled: boolean): Promise<void> {
    await tx.execute(sql`
      insert into notification_switches as ns (tenant_id, key, enabled, updated_by)
      select ${tenantId}::uuid, ${key}, ${enabled}, ${userId}::uuid
       where not ${enabled}::boolean or exists (select 1 from notification_switches where key = ${key})
      on conflict (tenant_id, key) do update
         set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()
       where ns.enabled is distinct from excluded.enabled`);
  }
}
