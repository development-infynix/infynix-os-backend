import { sql, type SQL } from 'drizzle-orm';
import type { CalendarEventType } from '../db/schema.js';
import { calendarAudience, eventLink, insertNotices, whenText } from './notifications.sql.js';

/*
 * What Calendar changes tell people (docs/notification-plan.md §5), as CTEs for
 * CalendarRepository's statements. `e` is always the CTE of the written event
 * and must return EVENT_RETURNING.
 */

/** What the event CTE returns so the notices can be written from it. */
export const EVENT_RETURNING = sql`id, tenant_id, type, title, status, starts_at, ends_at, location, visibility,
  cancel_reason, assignee_id, created_by, version`;

const link = eventLink(sql`e.tenant_id`, sql`case when e.type in ('task', 'followup') then e.ends_at else e.starts_at end`, sql`e.id`);
const starts = whenText(sql`e.tenant_id`, sql`e.starts_at`);
const due = whenText(sql`e.tenant_id`, sql`e.ends_at`);
/** The same for every notice about one write; the version makes each write its own. */
const about = sql`e.tenant_id, e.id as entity_id, 'calendar:' || e.id || ':v' || e.version as dedupe_key`;

/** Everyone an announcement or meeting concerns, for the event in `e`, members as they were before this statement. */
const audience = sql`
  select a.id as user_id from (${calendarAudience}) a where e.type = 'announcement' or e.visibility = 'open'
  union
  select m.user_id from calendar_meeting_members m where m.event_id = e.id and e.visibility = 'private'
  union
  select e.created_by where e.created_by is not null and e.type in ('announcement', 'meeting')`;

const changedKind = sql`case when e.type = 'announcement' then 'announcements.changed' else 'meetings.changed' end`;
const noun = sql`case when e.type = 'announcement' then 'Announcement' else 'Meeting' end`;

const calendarNotices = (rows: SQL, actorId: string) => insertNotices({ rows, actorId, entityType: 'calendar_event' });

/** After `create`; invitees come from its `valid` CTE (the table doesn't show them yet). */
export function createdNotices(type: CalendarEventType, visibility: 'open' | 'private' | null, actorId: string): SQL {
  if (type === 'task' || type === 'followup') {
    return calendarNotices(
      sql`select e.assignee_id as user_id, ${type === 'task' ? 'tasks.assigned' : 'followups.assigned'} as kind,
                 ${type === 'task' ? 'New task for you' : 'New follow-up for you'} as title,
                 e.title || ' · due ' || ${due} as body, ${link} as link, ${about}
            from e`,
      actorId,
    );
  }
  if (type === 'announcement') {
    return calendarNotices(
      sql`select a.id as user_id, 'announcements.posted' as kind, 'New announcement' as title,
                 e.title || ' · ' || ${starts} as body, ${link} as link, ${about}
            from e, (${calendarAudience}) a`,
      actorId,
    );
  }
  const invited = visibility === 'private';
  return calendarNotices(
    sql`select a.id as user_id, 'meetings.invited' as kind, ${invited ? 'You’re invited to a meeting' : 'New meeting'} as title,
               e.title || ' · ' || ${starts} || ' · ' || e.location as body, ${link} as link, ${about}
          from e, ${invited ? sql`valid` : sql`(${calendarAudience})`} a`,
    actorId,
  );
}

/**
 * After an announcement or meeting edit. `old` is the row before it, `added`
 * and `dropped` the member changes. Only a new time or place counts as a
 * change (D7), and nothing about a cancelled event does.
 */
export const editedNotices = (actorId: string): SQL =>
  calendarNotices(
    sql`select added.user_id, 'meetings.invited' as kind, 'You’re invited to a meeting' as title,
               e.title || ' · ' || ${starts} || ' · ' || e.location as body, ${link} as link, ${about}
          from e, added where e.status = 'scheduled'
        union all
        select dropped.user_id, 'meetings.invited', 'You’re no longer in a meeting',
               e.title || ' · ' || ${starts}, null, ${about}
          from e, dropped where e.status = 'scheduled' and e.visibility = 'private'
        union all
        select a.user_id, ${changedKind},
               ${noun} || case when old.starts_at <> e.starts_at or old.ends_at <> e.ends_at then ' moved' else ' place changed' end,
               e.title || ' · ' || ${starts} || coalesce(' · ' || e.location, ''), ${link}, ${about}
          from e cross join old cross join lateral (${audience}) a
         where e.status = 'scheduled'
           and (old.starts_at <> e.starts_at or old.ends_at <> e.ends_at or old.location is distinct from e.location)
           and not (e.visibility is not distinct from 'private' and a.user_id in (select user_id from dropped))`,
    actorId,
  );

export const cancelledNotices = (actorId: string): SQL =>
  calendarNotices(
    sql`select a.user_id, ${changedKind} as kind, ${noun} || ' cancelled' as title,
               e.title || ' · ' || ${starts} || coalesce(' · ' || e.cancel_reason, '') as body, ${link} as link, ${about}
          from e cross join lateral (${audience}) a`,
    actorId,
  );

export const restoredNotices = (actorId: string): SQL =>
  calendarNotices(
    sql`select a.user_id, ${changedKind} as kind, ${noun} || ' is back on' as title,
               e.title || ' · ' || ${starts} || coalesce(' · ' || e.location, '') as body, ${link} as link, ${about}
          from e cross join lateral (${audience}) a`,
    actorId,
  );

/** After a delete: only for something still ahead or still open. There's nothing left to link to. */
export const deletedNotices = (actorId: string): SQL =>
  calendarNotices(
    sql`select a.user_id, ${changedKind} as kind, ${noun} || ' cancelled' as title,
               e.title || ' · ' || ${starts} || ' · deleted' as body, null as link, ${about}
          from e cross join lateral (${audience}) a
         where e.type in ('announcement', 'meeting') and e.status = 'scheduled' and e.starts_at > now()
        union all
        select p.user_id, case when e.type = 'task' then 'tasks.status' else 'followups.status' end,
               case when e.type = 'task' then 'Task deleted' else 'Follow-up deleted' end,
               e.title, null, ${about}
          from e cross join lateral (values (e.assignee_id), (e.created_by)) p(user_id)
         where e.type in ('task', 'followup') and e.status not in ('completed', 'approved', 'cancelled')`,
    actorId,
  );

/** What each step is called for the people it's told to. Every step has one (checked by a test). */
export const TASK_STEP_TITLES: Record<string, string> = {
  start: 'Task started',
  submit: 'Task ready for your review',
  complete: 'Task completed',
  hold: 'Task put on hold',
  resume: 'Task resumed',
  approve: 'Task approved',
  reject: 'Task sent back',
  request_cancel: 'Asked to cancel a task',
  approve_cancel: 'Task cancelled',
  decline_cancel: 'Cancel request declined',
  withdraw_cancel: 'Cancel request withdrawn',
  cancel: 'Task cancelled',
  extend: 'Task has a new deadline',
  reopen: 'Task reopened',
  request_extension: 'Asked for more time on a task',
  approve_extension: 'More time approved',
  decline_extension: 'More time declined',
  withdraw_extension: 'Request for more time withdrawn',
};
export const FOLLOWUP_STEP_TITLES: Record<string, string> = {
  complete: 'Follow-up done, waiting for approval',
  no_answer: 'Follow-up: no answer, waiting for approval',
  fail: 'Follow-up failed',
  failed_reason: 'Reason added to a failed follow-up',
  cancel: 'Follow-up cancelled',
  request_cancel: 'Asked to cancel a follow-up',
  approve_cancel: 'Follow-up cancelled',
  decline_cancel: 'Cancel request declined',
  withdraw_cancel: 'Cancel request withdrawn',
  reschedule: 'Follow-up moved',
  reopen: 'Follow-up reopened',
  approve: 'Follow-up approved',
  cancel_no_answer: 'Follow-up cancelled',
};

export interface WorkChange {
  type: 'task' | 'followup';
  /** The step taken, or null for an edit. */
  step: string | null;
  /** The reason or remark that goes with a step. */
  reason: string | null;
  /** An edit that hands it to someone else. */
  reassigned: boolean;
  /** An edit that moves the deadline or follow-up time. */
  moved: boolean;
}

/**
 * After a task or follow-up change, for its creator and assignee; null when
 * nobody is told (a title, notes or priority edit). A reassignment also tells
 * the previous assignee, read from `old`, the row before the change.
 */
export function workNotices(change: WorkChange, actorId: string): SQL | null {
  const task = change.type === 'task';
  const name = task ? 'Task' : 'Follow-up';
  const dueBody = sql`e.title || ' · due ' || ${due}`;
  if (change.reassigned) {
    const kind = task ? 'tasks.assigned' : 'followups.assigned';
    // The new assignee's own row is left out of the other two, so nobody gets the wrong wording.
    return calendarNotices(
      sql`select e.assignee_id as user_id, ${kind} as kind, ${`${name} given to you`} as title,
                 ${dueBody} as body, ${link} as link, ${about}
            from e
          union all
          select p.user_id, ${kind}, ${`${name} given to someone else`}, e.title,
                 case when p.user_id = e.created_by then ${link} end, ${about}
            from e cross join old
           cross join lateral (select old.assignee_id as user_id union select e.created_by) p
           where p.user_id is distinct from e.assignee_id`,
      actorId,
    );
  }
  const titles = task ? TASK_STEP_TITLES : FOLLOWUP_STEP_TITLES;
  const title = change.step ? (titles[change.step] ?? `${name} updated`) : change.moved ? (task ? 'Task has a new deadline' : 'Follow-up moved') : null;
  if (!title) return null;
  const body = change.moved
    ? dueBody
    : change.reason
      ? sql`e.title || ' · ' || ${change.reason}::text`
      : sql`e.title`;
  return calendarNotices(
    sql`select p.user_id, ${task ? 'tasks.status' : 'followups.status'} as kind, ${title} as title,
               ${body} as body, ${link} as link, ${about}
          from e cross join lateral (select e.assignee_id as user_id union select e.created_by) p`,
    actorId,
  );
}
