import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { TenantTx } from '../db/tenant-db.js';
import { roleHasKey } from '../access/permissions.js';
import type { CalendarEventType, FollowupStatus, TaskPriority, TaskStatus } from '../db/schema.js';
import { eligibleOwners } from '../crm/crm-assignment.repository.js';
import {
  cancelledNotices,
  createdNotices,
  deletedNotices,
  editedNotices,
  EVENT_RETURNING,
  restoredNotices,
  workNotices,
} from '../notifications/calendar-notices.js';
import { DEFAULT_REPORTS_TIMEZONE } from '../reports/reports.repository.js';

/** An event as the repository reads it. Timestamps are ISO strings. */
export interface CalendarEventView {
  id: string;
  type: CalendarEventType;
  title: string;
  description: string | null;
  /** Announcements and meetings: scheduled | cancelled. Tasks: the stored TaskStatus. Follow-ups: a FollowupStatus. */
  status: 'scheduled' | 'cancelled' | TaskStatus | FollowupStatus;
  startsAt: string;
  endsAt: string;
  location: string | null;
  visibility: 'open' | 'private' | null;
  cancelReason: string | null;
  version: number;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  /** Meeting invitees (the creator is implicit and not listed). */
  members: { id: string; fullName: string }[];
  /** Whether the viewer is an invitee. */
  isMember: boolean;
  /* ---- Task only (null / 0 for other types) ---- */
  assigneeId: string | null;
  assigneeName: string | null;
  assigneeRole: 'owner' | 'manager' | 'staff' | null;
  priority: TaskPriority | null;
  previousStatus: TaskStatus | null;
  holdReason: string | null;
  holdUntil: string | null;
  completionRemarks: string | null;
  rejectCount: number;
  extensionUntil: string | null;
  extensionReason: string | null;
  /* ---- Follow-up only (null for other types) ---- */
  dealId: string | null;
  clientName: string | null;
  pipelineId: string | null;
  pipelineName: string | null;
  /** The deal's pipeline type: 'company' for an opportunity (the form and drawer say "Company"). */
  pipelineKind: 'client' | 'company' | null;
  failedReason: string | null;
  reopenReason: string | null;
  /** Follow-up only: 'no_answer' when the assignee reported no answer (docs/crm-statuses.md §3). */
  outcome: 'no_answer' | null;
  /** Follow-up only: the start of its due day in the company timezone (the assignee acts from then). */
  dueDayStart: string | null;
}

export interface CalendarPerson {
  id: string;
  fullName: string;
  role: 'owner' | 'manager' | 'staff';
}

export interface NewCalendarEvent {
  type: CalendarEventType;
  title: string;
  description: string | null;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  visibility: 'open' | 'private' | null;
  /** Task and follow-up. */
  assigneeId?: string | null;
  /** Task only. */
  priority?: TaskPriority | null;
  /** Follow-up only. */
  dealId?: string | null;
}

/** A task column and its new value (null clears it). */
export type TaskColumn =
  | 'title'
  | 'description'
  | 'status'
  | 'ends_at'
  | 'assignee_id'
  | 'priority'
  | 'previous_status'
  | 'hold_reason'
  | 'hold_until'
  | 'cancel_reason'
  | 'completion_remarks'
  | 'reject_count'
  | 'extension_until'
  | 'extension_reason'
  | 'failed_reason'
  | 'reopen_reason'
  | 'outcome'
  | 'deal_id';
export type TaskPatch = Partial<Record<TaskColumn, string | number | Date | null>>;

export interface LogEntry {
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  reason?: string | null;
  meta?: Record<string, unknown>;
}

export interface CalendarEventPatch {
  title?: string;
  description?: string | null;
  startsAt?: Date;
  endsAt?: Date;
  location?: string;
  visibility?: 'open' | 'private';
}

const iso = (column: SQL) => sql`(to_json(${column}) #>> '{}')`;
const uuidArray = (ids: readonly string[]) =>
  ids.length
    ? sql`array[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`
    : sql`'{}'::uuid[]`;

/**
 * Who can be invited, and who the people picker offers: active people in the
 * company who can open the Calendar (the owner, or a role with the `calendar` menu).
 */
const canOpenCalendar = (user: SQL) => roleHasKey(user, 'calendar');

/**
 * The one visibility rule (decision C3): announcements, and meetings that are
 * open or where the viewer is the creator or a member. The owner sees every
 * meeting in full, private ones included. RLS has already limited rows to the
 * viewer's company.
 */
const visibleTo = (me: string, owner: boolean) => sql`(
  e.deleted_at is null
  and (
    e.type = 'announcement'
    -- Tasks (T2, T3): the owner sees all; everyone else what they created or were given.
    or (e.type in ('task', 'followup') and (
      ${owner}
      or e.created_by = ${me}::uuid
      or e.assignee_id = ${me}::uuid
    ))
    or (e.type = 'meeting' and (
      ${owner}
      or e.visibility = 'open'
      or e.created_by = ${me}::uuid
      or exists (select 1 from calendar_meeting_members m where m.event_id = e.id and m.user_id = ${me}::uuid)
    ))
  )
)`;

/** One event with its creator's name and its members, as seen by `me`. */
const eventColumns = (me: string) => sql`
  e.id,
  e.type,
  e.title,
  e.description,
  e.status,
  ${iso(sql`e.starts_at`)} as "startsAt",
  ${iso(sql`e.ends_at`)} as "endsAt",
  e.location,
  e.visibility,
  e.cancel_reason as "cancelReason",
  e.version,
  e.created_by as "createdBy",
  cu.full_name as "createdByName",
  ${iso(sql`e.created_at`)} as "createdAt",
  ${iso(sql`e.updated_at`)} as "updatedAt",
  coalesce((
    select json_agg(json_build_object('id', mu.id, 'fullName', mu.full_name) order by lower(mu.full_name), mu.id)
      from calendar_meeting_members m join users mu on mu.id = m.user_id
     where m.event_id = e.id
  ), '[]'::json) as members,
  exists (select 1 from calendar_meeting_members m where m.event_id = e.id and m.user_id = ${me}::uuid) as "isMember",
  e.assignee_id as "assigneeId",
  au.full_name as "assigneeName",
  au.role as "assigneeRole",
  e.priority,
  e.previous_status as "previousStatus",
  e.hold_reason as "holdReason",
  ${iso(sql`e.hold_until`)} as "holdUntil",
  e.completion_remarks as "completionRemarks",
  e.reject_count as "rejectCount",
  ${iso(sql`e.extension_until`)} as "extensionUntil",
  e.extension_reason as "extensionReason",
  e.deal_id as "dealId",
  -- The deal's client, or for an opportunity its company (docs/pipeline-module.md Part 7).
  coalesce(fc.name, fco.name) as "clientName",
  fd.pipeline_id as "pipelineId",
  fp.name as "pipelineName",
  fp.kind as "pipelineKind",
  e.failed_reason as "failedReason",
  e.reopen_reason as "reopenReason",
  e.outcome,
  case when e.type = 'followup' then ${iso(sql`(date_trunc('day', e.ends_at at time zone tz.zone) at time zone tz.zone)`)} end
    as "dueDayStart"`;

const eventJoins = sql`
  left join users cu on cu.id = e.created_by
  left join users au on au.id = e.assignee_id
  left join crm_deals fd on fd.id = e.deal_id
  left join clients fc on fc.id = fd.client_id
  left join companies fco on fco.id = fd.company_id
  left join crm_pipelines fp on fp.id = fd.pipeline_id
  cross join (
    select coalesce((select s.timezone from report_settings s limit 1), ${DEFAULT_REPORTS_TIMEZONE}) as zone
  ) tz`;

/**
 * F4: follow-ups whose time has passed are saved as failed, in the same
 * statement as the read that notices them (no background job). The version
 * stays, since nobody changed it, so a step sent from an earlier read still
 * applies. The deal-history trigger dates its entry at the due time.
 * The read itself sees the rows as they were; `followupStatusAt` gives the
 * same answer from the clock.
 */
const lazyFail = (dealId?: string) => sql`
  failed_now as (
    update calendar_events
       set status = 'failed', updated_at = now()
     where type = 'followup' and status = 'follow_up' and deleted_at is null and ends_at <= now()
       ${dealId ? sql`and deal_id = ${dealId}::uuid` : sql``}
    returning id, tenant_id
  ),
  failed_logged as (
    insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status, to_status, meta)
    select tenant_id, id, null, 'failed', 'follow_up', 'failed', '{"automatic": true}'::jsonb from failed_now
  )`;

/** Who a task may be assigned to by this person (T3, T4). */
const assignScope = (assign?: { me: string; role: 'owner' | 'manager' | 'staff' }) => {
  if (!assign || assign.role === 'owner') return sql``;
  if (assign.role === 'manager') return sql`and (u.id = ${assign.me}::uuid or u.role = 'staff')`;
  return sql`and u.id = ${assign.me}::uuid`;
};

/** Statuses of an active follow-up: open, or completed and waiting for approval (one per deal). */
const ACTIVE_FOLLOWUP_SQL = sql.raw(`('follow_up', 'failed', 'request_cancelation', 'completed')`);

/** SQL: the deal has an active follow-up (other than `exceptEventId`). */
const activeFollowupOn = (dealId: SQL, exceptEventId: string | null) => sql`exists (
  select 1 from calendar_events af
   where af.deal_id = ${dealId} and af.type = 'followup' and af.deleted_at is null
     and af.status in ${ACTIVE_FOLLOWUP_SQL}
     ${exceptEventId ? sql`and af.id <> ${exceptEventId}::uuid` : sql``})`;

interface FollowupTarget {
  pipelineId: string;
  ownerId: string | null;
  seen: boolean;
  eligible: boolean;
  /** The deal already has another active follow-up. */
  busy: boolean;
}

@Injectable()
export class CalendarRepository {
  /**
   * Events in [from, to) the viewer can see, earliest first, at most `cap`:
   * announcements and meetings that overlap it, tasks whose deadline falls in
   * it (a task shows on its deadline day, T8).
   */
  async list(
    tx: TenantTx,
    me: string,
    owner: boolean,
    from: Date,
    to: Date,
    cap: number,
  ): Promise<CalendarEventView[]> {
    const result = await tx.execute<CalendarEventView>(sql`
      with ${lazyFail()}
      select ${eventColumns(me)}
        from calendar_events e ${eventJoins}
       where ${visibleTo(me, owner)}
         and (
           (e.type in ('task', 'followup')
             and e.ends_at >= ${from.toISOString()}::timestamptz
             and e.ends_at < ${to.toISOString()}::timestamptz)
           or (e.type not in ('task', 'followup')
             and e.starts_at < ${to.toISOString()}::timestamptz
             and e.ends_at > ${from.toISOString()}::timestamptz)
         )
       order by case when e.type in ('task', 'followup') then e.ends_at else e.starts_at end, e.id
       limit ${cap}`);
    return result.rows;
  }

  /**
   * A deal's active follow-up (the deal drawer): open, or completed and waiting
   * for approval. Approved and cancelled ones live in the deal's History. An
   * overdue one is saved as failed in the same statement (F4).
   */
  async listForDeal(tx: TenantTx, me: string, owner: boolean, dealId: string, cap: number): Promise<CalendarEventView[]> {
    const result = await tx.execute<CalendarEventView>(sql`
      with ${lazyFail(dealId)}
      select ${eventColumns(me)}
        from calendar_events e ${eventJoins}
       where e.deal_id = ${dealId}::uuid and e.type = 'followup' and ${visibleTo(me, owner)}
         and e.status in ${ACTIVE_FOLLOWUP_SQL}
       order by e.ends_at, e.id
       limit ${cap}`);
    return result.rows;
  }

  /** One event, or null when it doesn't exist, was deleted, or the viewer can't see it. */
  async find(
    tx: TenantTx,
    me: string,
    owner: boolean,
    id: string,
  ): Promise<CalendarEventView | null> {
    const result = await tx.execute<CalendarEventView>(sql`
      with ${lazyFail()}
      select ${eventColumns(me)}
        from calendar_events e ${eventJoins}
       where e.id = ${id}::uuid and ${visibleTo(me, owner)}`);
    return result.rows[0] ?? null;
  }

  /**
   * Inserts the event, its members, the `created` log entry and the
   * notifications in one statement. Members must be active people in the company who can open the
   * Calendar; the creator is never stored as a member. Returns the new id and
   * how many of `memberIds` qualified (the caller rejects a shortfall).
   */
  async create(
    tx: TenantTx,
    tenantId: string,
    me: string,
    event: NewCalendarEvent,
    memberIds: readonly string[],
  ): Promise<{ id: string; validMembers: number }> {
    const result = await tx.execute<{ id: string; validMembers: number }>(sql`
      with e as (
        insert into calendar_events (tenant_id, type, title, description, status, starts_at, ends_at,
                                     location, visibility, assignee_id, priority, deal_id, created_by)
        values (
          ${tenantId}::uuid, ${event.type}, ${event.title}, ${event.description},
          ${event.type === 'task' ? 'assigned' : event.type === 'followup' ? 'follow_up' : 'scheduled'},
          ${event.startsAt.toISOString()}::timestamptz, ${event.endsAt.toISOString()}::timestamptz,
          ${event.location}, ${event.visibility}, ${event.assigneeId ?? null}::uuid, ${event.priority ?? null},
          ${event.dealId ?? null}::uuid, ${me}::uuid
        )
        returning ${EVENT_RETURNING}
      ),
      valid as (
        select u.id from users u
         where u.id = any(${uuidArray(memberIds)}) and u.id <> ${me}::uuid and u.is_active and ${canOpenCalendar(sql`u`)}
      ),
      m as (
        insert into calendar_meeting_members (tenant_id, event_id, user_id)
        select e.tenant_id, e.id, valid.id from e, valid
        returning user_id
      ),
      l as (
        insert into calendar_event_log (tenant_id, event_id, actor_id, action, to_status)
        select e.tenant_id, e.id, ${me}::uuid, 'created', e.status from e
      ),
      n as (${createdNotices(event.type, event.visibility, me)})
      select e.id, (select count(*) from valid)::int as "validMembers", (select count(*) from m)::int as inserted
        from e`);
    return result.rows[0];
  }

  /**
   * Applies an edit against the version that was read, replaces the member
   * list when `memberIds` is given (removing the dropped, adding the new),
   * logs it and notifies, all in one statement. `updated` is 0 when the version was
   * stale or the event is gone.
   */
  async update(
    tx: TenantTx,
    me: string,
    id: string,
    version: number,
    patch: CalendarEventPatch,
    memberIds: readonly string[] | null,
    changed: string[],
  ): Promise<{ updated: number; validMembers: number }> {
    const sets: SQL[] = [sql`version = version + 1`, sql`updated_at = now()`];
    if (patch.title !== undefined) sets.push(sql`title = ${patch.title}`);
    if (patch.description !== undefined)
      sets.push(sql`description = ${patch.description}`);
    if (patch.startsAt)
      sets.push(sql`starts_at = ${patch.startsAt.toISOString()}::timestamptz`);
    if (patch.endsAt)
      sets.push(sql`ends_at = ${patch.endsAt.toISOString()}::timestamptz`);
    if (patch.location !== undefined)
      sets.push(sql`location = ${patch.location}`);
    if (patch.visibility !== undefined)
      sets.push(sql`visibility = ${patch.visibility}`);
    const replace = memberIds !== null;
    const ids = memberIds ?? [];

    const result = await tx.execute<{
      updated: number;
      validMembers: number;
    }>(sql`
      with old as (
        select starts_at, ends_at, location from calendar_events where id = ${id}::uuid
      ),
      e as (
        update calendar_events set ${sql.join(sets, sql`, `)}
         where id = ${id}::uuid and version = ${version} and deleted_at is null
        returning ${EVENT_RETURNING}
      ),
      valid as (
        select u.id from users u, e
         where ${replace} and u.id = any(${uuidArray(ids)}) and u.id is distinct from e.created_by
           and u.is_active and ${canOpenCalendar(sql`u`)}
      ),
      dropped as (
        delete from calendar_meeting_members m using e
         where ${replace} and m.event_id = e.id and m.user_id <> all(${uuidArray(ids)})
        returning m.user_id
      ),
      added as (
        insert into calendar_meeting_members (tenant_id, event_id, user_id)
        select e.tenant_id, e.id, valid.id from e, valid
        on conflict do nothing
        returning user_id
      ),
      l as (
        insert into calendar_event_log (tenant_id, event_id, actor_id, action, meta)
        select e.tenant_id, e.id, ${me}::uuid, 'updated', ${JSON.stringify({ changed })}::jsonb from e
      ),
      n as (${editedNotices(me)})
      select (select count(*) from e)::int as updated, (select count(*) from valid)::int as "validMembers"`);
    return result.rows[0];
  }

  /** Cancels a scheduled event against the version that was read, and logs it. */
  async cancel(
    tx: TenantTx,
    me: string,
    id: string,
    version: number,
    reason: string | null,
  ): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      with e as (
        update calendar_events
           set status = 'cancelled', cancel_reason = ${reason}, version = version + 1, updated_at = now()
         where id = ${id}::uuid and version = ${version} and status = 'scheduled' and deleted_at is null
        returning ${EVENT_RETURNING}
      ),
      l as (
        insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status, to_status, reason)
        select e.tenant_id, e.id, ${me}::uuid, 'cancelled', 'scheduled', 'cancelled', ${reason} from e
      ),
      n as (${cancelledNotices(me)})
      select id from e`);
    return result.rows.length > 0;
  }

  /**
   * Brings a cancelled event back (only while its start is still ahead),
   * against the version that was read, and logs it.
   */
  async restore(
    tx: TenantTx,
    me: string,
    id: string,
    version: number,
  ): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      with e as (
        update calendar_events
           set status = 'scheduled', cancel_reason = null, version = version + 1, updated_at = now()
         where id = ${id}::uuid and version = ${version} and status = 'cancelled'
           and starts_at > now() and deleted_at is null
        returning ${EVENT_RETURNING}
      ),
      l as (
        insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status, to_status)
        select e.tenant_id, e.id, ${me}::uuid, 'restored', 'cancelled', 'scheduled' from e
      ),
      n as (${restoredNotices(me)})
      select id from e`);
    return result.rows.length > 0;
  }

  /**
   * One task change (an edit or a workflow step) against the version that was
   * read, with its log entry and notifications, in one statement. False when the version was
   * stale or the task is gone.
   */
  async updateTask(
    tx: TenantTx,
    me: string,
    id: string,
    version: number,
    patch: TaskPatch,
    log: LogEntry,
    type: 'task' | 'followup' = 'task',
  ): Promise<boolean> {
    const sets: SQL[] = [sql`version = version + 1`, sql`updated_at = now()`];
    for (const [column, value] of Object.entries(patch) as [TaskColumn, TaskPatch[TaskColumn]][]) {
      const v = value instanceof Date ? value.toISOString() : value;
      const cast =
        column === 'ends_at' || column === 'hold_until' || column === 'extension_until'
          ? sql`::timestamptz`
          : column === 'assignee_id' || column === 'deal_id'
            ? sql`::uuid`
            : column === 'reject_count'
              ? sql`::int`
              : sql``;
      sets.push(sql`${sql.identifier(column)} = ${v}${cast}`);
    }
    // A task's log names its step in `meta` (its action is the log wording); a follow-up's action is the step.
    const edited = log.action === 'updated' || log.action === 'reassigned';
    const notices = workNotices(
      {
        type,
        step: edited ? null : typeof log.meta?.step === 'string' ? log.meta.step : log.action,
        reason: log.reason ?? null,
        reassigned: patch.assignee_id !== undefined,
        moved: patch.ends_at !== undefined,
      },
      me,
    );
    const result = await tx.execute<{ id: string }>(sql`
      with old as (
        select assignee_id from calendar_events where id = ${id}::uuid
      ),
      e as (
        update calendar_events set ${sql.join(sets, sql`, `)}
         where id = ${id}::uuid and version = ${version} and type = ${type} and deleted_at is null
        returning ${EVENT_RETURNING}
      ),
      l as (
        insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status, to_status, reason, meta)
        select e.tenant_id, e.id, ${me}::uuid, ${log.action}, ${log.fromStatus ?? null}, ${log.toStatus ?? null},
               ${log.reason ?? null}, ${JSON.stringify(log.meta ?? {})}::jsonb
          from e
      )${notices ? sql`,
      n as (${notices})` : sql``}
      select id from e`);
    return result.rows.length > 0;
  }

  /** Whether `userId` is an active person in the company who can open the Calendar, and their role. */
  async assignable(tx: TenantTx, userId: string): Promise<{ role: 'owner' | 'manager' | 'staff' } | null> {
    const result = await tx.execute<{ role: 'owner' | 'manager' | 'staff' }>(sql`
      select u.role from users u
       where u.id = ${userId}::uuid and u.is_active and ${canOpenCalendar(sql`u`)}`);
    return result.rows[0] ?? null;
  }

  /** Soft delete (the log keeps the event), logs it and notifies. */
  async remove(tx: TenantTx, me: string, id: string): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      with e as (
        update calendar_events
           set deleted_at = now(), deleted_by = ${me}::uuid, version = version + 1, updated_at = now()
         where id = ${id}::uuid and deleted_at is null
        returning ${EVENT_RETURNING}
      ),
      l as (
        insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status)
        select e.tenant_id, e.id, ${me}::uuid, 'deleted', e.status from e
      ),
      n as (${deletedNotices(me)})
      select id from e`);
    return result.rows.length > 0;
  }

  /** The company's timezone (shared with Reports for now) and today in it. */
  async context(tx: TenantTx): Promise<{ timezone: string; today: string }> {
    const zone = sql`coalesce(s.timezone, ${DEFAULT_REPORTS_TIMEZONE})`;
    const result = await tx.execute<{ timezone: string; today: string }>(sql`
      select ${zone} as timezone, (now() at time zone ${zone})::date::text as today
        from (select 1) as one
        left join report_settings s on true`);
    return result.rows[0];
  }

  /* ---- Follow-up form (docs/pipeline-module.md Part 6 §3) ---- */

  /** Pipelines the creator can pick: all of them for the Owner, else those they're on. */
  async followupPipelines(
    tx: TenantTx,
    me: string,
    owner: boolean,
  ): Promise<{ id: string; name: string; kind: 'client' | 'company' }[]> {
    const result = await tx.execute<{ id: string; name: string; kind: 'client' | 'company' }>(sql`
      select p.id, p.name, p.kind from crm_pipelines p
       where ${owner} or exists (select 1 from crm_pipeline_users pu where pu.pipeline_id = p.id and pu.user_id = ${me}::uuid)
       order by p.position, p.created_at, p.id`);
    return result.rows;
  }

  /** Whether the creator can see the pipeline (the Owner: it exists). */
  async seesPipeline(tx: TenantTx, me: string, owner: boolean, pipelineId: string): Promise<boolean> {
    const result = await tx.execute<{ ok: boolean }>(sql`
      select exists (
        select 1 from crm_pipelines p
         where p.id = ${pipelineId}::uuid
           and (${owner} or exists (select 1 from crm_pipeline_users pu where pu.pipeline_id = p.id and pu.user_id = ${me}::uuid))
      ) as ok`);
    return Boolean(result.rows[0]?.ok);
  }

  /** F6: the people who can own deals in the pipeline (its access list), optionally only `only`. */
  async followupAssignees(tx: TenantTx, pipelineId: string, only?: string): Promise<CalendarPerson[]> {
    const result = await tx.execute<CalendarPerson>(sql`
      select u.id, u.full_name as "fullName", u.role
        from (${eligibleOwners(sql`${pipelineId}::uuid`)}) e
        join users u on u.id = e.user_id
       where ${only ? sql`u.id = ${only}::uuid` : sql`true`}
       order by lower(u.full_name), u.id`);
    return result.rows;
  }

  /** Deals in the pipeline owned by the assignee whose client (or company) matches `q`, at most `limit`. */
  async followupDeals(
    tx: TenantTx,
    pipelineId: string,
    assigneeId: string,
    query: string,
    limit: number,
  ): Promise<{ id: string; clientName: string; stageName: string }[]> {
    const term = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const match = term
      ? sql`and (c.name ilike ${`%${term}%`} or c.email ilike ${`%${term}%`} or c.phone ilike ${`%${term}%`})`
      : sql``;
    const result = await tx.execute<{ id: string; clientName: string; stageName: string }>(sql`
      select d.id, c.name as "clientName", s.name as "stageName"
        from crm_deals d
        -- The subject: the client, or for an opportunity the company.
        cross join lateral (
          select coalesce(cl.name, co.name) as name, coalesce(cl.email, co.email) as email,
                 coalesce(cl.phone, co.phone) as phone
            from (select 1) one
            left join clients cl on cl.id = d.client_id
            left join companies co on co.id = d.company_id
        ) c
        join crm_pipeline_stages s on s.id = d.stage_id
       where d.pipeline_id = ${pipelineId}::uuid and d.owner_id = ${assigneeId}::uuid ${match}
         -- One active follow-up per deal: a deal that has one isn't offered.
         and not ${activeFollowupOn(sql`d.id`, null)}
       order by case when c.name ilike ${`${term}%`} then 0 else 1 end, lower(c.name), d.id
       limit ${limit}`);
    return result.rows;
  }

  /**
   * Everything creating a follow-up checks, in one read: the deal's pipeline
   * and owner, whether the creator can see that pipeline, and whether the
   * assignee can own deals there (F6).
   */
  async followupTarget(
    tx: TenantTx,
    me: string,
    owner: boolean,
    dealId: string,
    assigneeId: string,
    exceptEventId: string | null = null,
  ): Promise<FollowupTarget | null> {
    const result = await tx.execute<FollowupTarget>(sql`
      select d.pipeline_id as "pipelineId", d.owner_id as "ownerId",
             (${owner} or exists (select 1 from crm_pipeline_users pu where pu.pipeline_id = d.pipeline_id and pu.user_id = ${me}::uuid)) as seen,
             exists (select 1 from (${eligibleOwners(sql`d.pipeline_id`)}) e where e.user_id = ${assigneeId}::uuid) as eligible,
             ${activeFollowupOn(sql`d.id`, exceptEventId)} as busy
        from crm_deals d
       where d.id = ${dealId}::uuid`);
    return result.rows[0] ?? null;
  }

  /**
   * One follow-up's history: the deal History entries that carry its id
   * (on whichever deal it was on at the time), newest first.
   */
  async followupHistory(tx: TenantTx, eventId: string, limit: number) {
    const result = await tx.execute<{
      id: string;
      action: string;
      actorId: string | null;
      actorName: string | null;
      details: Record<string, unknown>;
      createdAt: string;
    }>(sql`
      select l.id, l.action, l.actor_id as "actorId", l.actor_name as "actorName", l.details,
             to_char(l.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt"
        from crm_deal_logs l
       where l.action like 'followup%' and l.details ->> 'eventId' = ${eventId}
       order by l.created_at desc, l.id desc
       limit ${limit}`);
    return result.rows;
  }

  /**
   * Logs a task's failure (T8: it's derived from the deadline, not saved), once
   * per deadline and dated at it, so History shows it. A no-op unless the
   * task's deadline has passed while it was assigned or in progress (or on a
   * hold that has ended), or it's saved as failed. Called when its History is
   * read and before any step or edit, so a failure later undone still shows.
   */
  async recordTaskFailure(tx: TenantTx, eventId: string): Promise<void> {
    const deadline = sql`to_char(e.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
    await tx.execute(sql`
      insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status, to_status, meta, created_at)
      select e.tenant_id, e.id, null, 'failed',
             case when e.status = 'on_hold' then coalesce(e.previous_status, 'assigned') else e.status end,
             'failed', jsonb_build_object('automatic', true, 'deadline', ${deadline}), e.ends_at
        from calendar_events e
       where e.id = ${eventId}::uuid and e.type = 'task' and e.deleted_at is null and e.ends_at <= now()
         and (e.status in ('assigned', 'progress', 'failed')
              or (e.status = 'on_hold' and e.hold_until <= now()
                  and coalesce(e.previous_status, 'assigned') in ('assigned', 'progress')))
         and not exists (
           select 1 from calendar_event_log l
            where l.event_id = e.id and l.action = 'failed' and l.meta ->> 'deadline' = ${deadline})`);
  }

  /**
   * A task's history from its own log, newest first. People are named as
   * they're called now (the log keeps ids): the actor, and on a reassign or an
   * assignee change the people before and after.
   */
  async taskHistory(tx: TenantTx, eventId: string, limit: number) {
    const result = await tx.execute<{
      id: string;
      action: string;
      actorId: string | null;
      actorName: string | null;
      fromStatus: string | null;
      toStatus: string | null;
      reason: string | null;
      meta: Record<string, unknown>;
      assigneeFromName: string | null;
      assigneeToName: string | null;
      createdAt: string;
    }>(sql`
      select l.id, l.action, l.actor_id as "actorId", u.full_name as "actorName",
             l.from_status as "fromStatus", l.to_status as "toStatus", l.reason, l.meta,
             (select f.full_name from users f where f.id::text = l.meta #>> '{changes,assignee,from}') as "assigneeFromName",
             (select t.full_name from users t
               where t.id::text = coalesce(l.meta #>> '{changes,assignee,to}', l.meta ->> 'assigneeId')) as "assigneeToName",
             to_char(l.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt"
        from calendar_event_log l
        left join users u on u.id = l.actor_id
       where l.event_id = ${eventId}::uuid
       order by l.created_at desc, l.id desc
       limit ${limit}`);
    return result.rows;
  }

  /** Whether the deal already has an active follow-up other than `exceptEventId` (one per deal). */
  async dealHasActiveFollowup(tx: TenantTx, dealId: string, exceptEventId: string): Promise<boolean> {
    const result = await tx.execute<{ busy: boolean }>(sql`select ${activeFollowupOn(sql`${dealId}::uuid`, exceptEventId)} as busy`);
    return result.rows[0]?.busy ?? false;
  }

  /**
   * People who can open the Calendar, for the invite picker; with `assign`,
   * narrowed to whom the viewer may give a task (T3, T4): the owner anyone,
   * a manager staff or themselves, staff only themselves.
   */
  async people(
    tx: TenantTx,
    query: string,
    limit: number,
    assign?: { me: string; role: 'owner' | 'manager' | 'staff' },
  ): Promise<CalendarPerson[]> {
    const term = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const match = term
      ? sql`and (u.full_name ilike ${`%${term}%`} or u.email ilike ${`%${term}%`})`
      : sql``;
    const result = await tx.execute<CalendarPerson>(sql`
      select u.id, u.full_name as "fullName", u.role
        from users u
       where u.is_active and ${canOpenCalendar(sql`u`)} ${match} ${assignScope(assign)}
       order by case when u.full_name ilike ${`${term}%`} then 0 else 1 end, lower(u.full_name), u.id
       limit ${limit}`);
    return result.rows;
  }
}
