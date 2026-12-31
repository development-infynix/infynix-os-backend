import { sql, type SQL } from 'drizzle-orm';
import { roleHasKey } from '../access/permissions.js';
import type { NotificationKind } from '../db/schema.js';

/*
 * SQL fragments that write notifications (docs/notification-plan.md §5). They
 * run nothing themselves: a repository adds `insertNotices(...)` as one more
 * CTE of the statement that makes the change, so notifying costs no round
 * trip and rolls back with the change.
 */

/** People who can open the Calendar: who announcements and open meetings are for. */
export const calendarAudience = sql`
  select u.id from users u where u.is_active and ${roleHasKey(sql`u`, 'calendar')}`;

/** "31 Dec, 4:30 PM" in the company's timezone (function in the notifications migration). */
export const whenText = (tenant: SQL, at: SQL) => sql`calendar_when(${tenant}, ${at})`;
/** The Calendar opened on this item, on the day it shows. */
export const eventLink = (tenant: SQL, at: SQL, id: SQL) => sql`calendar_event_link(${tenant}, ${at}, ${id})`;

/** The Owner turned this event off for the company (§5a). */
const switchedOff = (kind: SQL) =>
  sql`exists (select 1 from notification_switches ns where ns.key = ${kind} and not ns.enabled)`;

export interface Notices {
  /**
   * A query giving one row per recipient with the columns `user_id`, `kind`,
   * `title`, `body`, `link`, `tenant_id`, `entity_id` and `dedupe_key`. It must
   * read rows the same statement changed from their CTE, not from the table:
   * the table still shows them as they were.
   */
  rows: SQL;
  /** Who made the change: never notified about it. */
  actorId: string;
  entityType: 'calendar_event' | 'report' | 'payment';
}

/** The insert itself, for active people only and one per person. Goes inside `with x as (...)`. */
export const insertNotices = ({ rows, actorId, entityType }: Notices): SQL => sql`
  insert into notifications (tenant_id, user_id, kind, title, body, link, actor_id, entity_type, entity_id, dedupe_key)
  select distinct on (nu.id)
         r.tenant_id, nu.id, r.kind, left(r.title, 200), left(r.body, 500), r.link,
         ${actorId}::uuid, ${entityType}, r.entity_id, r.dedupe_key
    from (${rows}) r
    join users nu on nu.id = r.user_id
   where nu.is_active and nu.id <> ${actorId}::uuid and not ${switchedOff(sql`r.kind`)}
   order by nu.id
  on conflict (tenant_id, user_id, dedupe_key) do nothing`;

/** Failures before this feature existed aren't notified. */
const FAILED_SINCE = '2026-12-31T00:00:00Z';

/**
 * The reader's own missing "failed" notices (§5): tasks and follow-ups they
 * were given or created whose time has passed. No background job: the inbox
 * read adds them, once per deadline, dated at it. The rules match
 * `recordTaskFailure` (tasks) and `lazyFail` (follow-ups; one failed by hand
 * has a reason and was notified as a step).
 */
export const insertFailedNotices = (userId: string): SQL => sql`
  insert into notifications (tenant_id, user_id, kind, title, body, link, entity_type, entity_id, dedupe_key, created_at)
  select e.tenant_id, me.id, k.kind,
         case when e.type = 'task' then 'Task failed' else 'Follow-up failed' end,
         left(e.title || ' · was due ' || ${whenText(sql`e.tenant_id`, sql`e.ends_at`)}, 500),
         ${eventLink(sql`e.tenant_id`, sql`e.ends_at`, sql`e.id`)}, 'calendar_event', e.id,
         'failed:' || e.id || ':' || to_char(e.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), e.ends_at
    from users me
    join calendar_events e on e.assignee_id = me.id or e.created_by = me.id
   cross join lateral (select case when e.type = 'task' then 'tasks.failed' else 'followups.failed' end as kind) k
   where me.id = ${userId}::uuid and ${roleHasKey(sql`me`, 'calendar')}
     and e.deleted_at is null
     and e.ends_at <= now()
     and e.ends_at > greatest(now() - interval '30 days', ${FAILED_SINCE}::timestamptz)
     and (
       (e.type = 'task' and (
         e.status in ('assigned', 'progress', 'failed')
         or (e.status = 'on_hold' and e.hold_until <= now()
             and coalesce(e.previous_status, 'assigned') in ('assigned', 'progress'))))
       or (e.type = 'followup' and (
         e.status = 'follow_up' or (e.status = 'failed' and e.failed_reason is null)))
     )
     and not exists (
       select 1 from notification_switches ns
        where ns.key = k.kind and (not ns.enabled or ns.updated_at >= e.ends_at))
  on conflict (tenant_id, user_id, dedupe_key) do nothing`;

/** Switches that already do something. The reminders (`soon`, `missing`) join in Phase 3. */
export const AVAILABLE_SWITCHES = [
  'announcements.posted',
  'announcements.changed',
  'meetings.invited',
  'meetings.changed',
  'tasks.assigned',
  'tasks.status',
  'tasks.failed',
  'followups.assigned',
  'followups.status',
  'followups.failed',
  'reports.remarked',
  'payments.recorded',
  'payments.voided',
] as const satisfies readonly NotificationKind[];
export type AvailableSwitch = (typeof AVAILABLE_SWITCHES)[number];
