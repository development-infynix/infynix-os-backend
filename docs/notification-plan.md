# Notifications plan (multitenant)

A shared notifications module for infynix-os: an in-app inbox and Web Push,
driven by changes inside the app and by due times. It unblocks the items that
currently wait on notifications in [calendar-plan.md](calendar-plan.md) (Phase
4), [reports-module.md](reports-module.md) ("Not in this version"),
[payments-module.md](payments-module.md) (§10 #3) and
[pipeline-todo.md](pipeline-todo.md) (§3).

- **Status:** Phase 1 (inbox, triggers, Owner's switches) built 2026-12-31; the
  rest is not built. As built: §3a. Plan checked against the code and corrected on
  2026-12-31 (what changed: §12). The choices in §10 are written into the plan
  as recommended; they are not owner-confirmed yet.
- **Backend:** NestJS 12 · Fastify · Drizzle ORM · PostgreSQL (Neon),
  `TenantDb.run()` with row-level security
- **Frontend:** React 19 · TanStack Router/Query · Tailwind 4, Cloudflare Pages
- **Related:** [calendar-plan.md](calendar-plan.md),
  [calendar-module.md](calendar-module.md), [reports-module.md](reports-module.md),
  [payments-module.md](payments-module.md), [pipeline-todo.md](pipeline-todo.md),
  [role-permissions.md](role-permissions.md), [performance.md](performance.md),
  [servers.md](servers.md), [userauth.md](userauth.md)

---

## 1. What is already agreed

From [calendar-plan.md](calendar-plan.md) §"Phase 4: notifications and push
(design agreed, not built)":

| # | Decision |
|---|---|
| N1 | **Action-triggered** notifications (invited, meeting changed or cancelled, announcement posted; remarks on reports) are written in the **same transaction** as the change; the push is sent **after commit**. No job. |
| N2 | **Clock-triggered** notifications ("starts in 10 minutes", "today's report not filed", later task deadlines) use a `scheduled_notifications` table and an in-process timer that sleeps until the earliest due row, sends, and re-arms; on startup it catches up and drops reminders that no longer make sense. Idle nights cost nothing on the Neon free tier. |
| N3 | **Push:** standard Web Push (VAPID) with a service worker on the Cloudflare Pages frontend. iPhones need the app added to the Home Screen (iOS 16.4+). |
| N4 | **Open:** whether Stackshift sleeps when idle. If it does, a hosted delayed-message service (for example Upstash QStash) calls the backend at each due time instead of the in-process timer. |

This plan proposes two changes to N2:

- **The report reminder goes out 30 minutes before the due time**, not at it
  (D8). At the due time the person is already late.
- **No `@nestjs/locks`.** Rows are claimed with `FOR UPDATE SKIP LOCKED` (§6), so
  a second instance can't send the same reminder twice. A lock would also stop
  the instance that saved a new event from waking the timer on the one holding it.

**N4 so far:** on 2026-12-31 the live `/api/v1/health` reported an `uptime` of
69,614 s (about 19 hours), so the process had not restarted in that time. That is
a good sign, not proof: we don't know that those hours were quiet. Check again
after a night with no use.

## 2. Constraints from the codebase

- **Tenant isolation:** company-owned tables are reached through
  `TenantDb.run(tenantId, …)` (`src/db/tenant-db.ts`), which sets
  `app.tenant_id`, `app.user_id` and `role = infynix_tenant` in one statement.
  New tables use `pgTable.withRLS`, unique `(tenant_id, id)`, composite FKs to
  `users(tenant_id, id)` with column-level `ON DELETE SET NULL` for person
  columns, a `tenant_isolation` policy, and explicit grants in the migration.
  Global tables (`users`, `tenants`, `sessions`) use the owner connection, which
  bypasses RLS.
- **Round trips:** each costs about 165 ms from a dev machine
  ([performance.md](performance.md)). `BEGIN`, setup and `COMMIT` already take
  three. Notification rows go in **as CTEs of the triggering statement**, never
  in a query per recipient.
- **Snapshot rule:** every part of one SQL statement sees the data as it was
  before the statement. A recipient CTE can't read the
  `calendar_meeting_members` rows a sibling CTE is inserting or deleting; it must
  use that CTE's `returning` output.
- **Network calls outside the transaction:** push is sent after `TenantDb.run`
  resolves. A failed push never fails the write; the inbox is the source of truth.
- **Writes that don't pass through `CalendarService`:** database triggers change
  calendar rows too. `crm_followups_follow_owner` reassigns or cancels follow-ups
  when a deal's owner changes, `calendar_followups_cancel_for_deleted_assignee`
  cancels them, and `calendar_tasks_return_to_creator` hands tasks back when a
  member is deleted.
- **Lazy failures:** follow-ups and tasks past their time become failed when
  read (`lazyFail`, `recordTaskFailure`), not at the instant itself.
- **Sessions:** `sessions` rows are deleted on sign-out, password reset,
  deactivation and account deletion. They last at most 7 days
  (`SESSION_ABSOLUTE_TTL`), and expired rows are pruned at the next sign-in.
- **Background context:** `app.user_id` is set on HTTP requests only.
  Scheduler writes have no actor.
- **Frontend:** the header pill in
  `frontend/src/mainpage/components/Header.tsx` is the place for the bell. Deep
  links exist: `/calendar?month&date&event`, `/reports?page&date&userId`.
  `query-client.ts` turns `refetchOnWindowFocus` off by default.

---

## 3. Phases

Each phase ships something people can use.

| Phase | Scope | Status |
|---|---|---|
| 0 | Repeat the N4 check after a quiet night (needed before Phase 3 only) | Not started |
| 1 | **Inbox:** `notifications` table, inbox API, bell, Calendar, Reports and Payments action triggers, failed tasks and follow-ups, the Owner's Notifications card (§5a) | Built 2026-12-31 |
| 2 | **Push:** VAPID keys, subscriptions, service worker, sending after commit | Not started |
| 3 | **Reminders:** `scheduled_notifications`, timer, backfill of existing events (needs N4 answered) | Not started |
| 4 | Payment due-date reminders, personal preferences, retention | Later |

### Todo

**Phase 1**

- [x] Schema and migration: `notifications`, `notification_switches`, trigger functions updated from their latest versions
- [x] Backend `notifications` module: inbox API, switches API, `NotificationsSql`
- [x] Calendar triggers: announcements, meetings, tasks, follow-ups
- [x] **Title and description edits to meetings and announcements notify nobody (D7)**
- [x] Reports remarks; payments recorded and voided
- [x] Failed tasks and follow-ups on inbox read
- [x] Bell and drawer in the header; `/payments?payment=<id>`
- [x] Owner's Notifications card and switches
- [x] Unit and e2e tests

**Phase 3**

- [ ] **Report reminder 30 minutes before the due time, to Managers and Staff only (D8, D9)**
- [ ] **Reminders 15 minutes before follow-ups and 1 hour before task deadlines (D10)**
- [ ] Update N2's wording in [calendar-plan.md](calendar-plan.md) to match

## 3a. Phase 1 as built

- **Backend** `src/notifications/`: `notifications.sql.ts` (the insert, the
  "failed" insert, the available switches), `calendar-notices.ts` (wording and
  recipients for Calendar changes), and the inbox and switches API. The Calendar,
  Reports and Payments repositories add these as CTEs; there is no
  `NotificationsSql` class.
- **A notification's `kind` is its switch key** (`tasks.status`), so there is no
  separate map between the two.
- **Migrations** `20261231085633_notifications` and
  `20261231090315_notifications_link_check` (fixes the first one's link check;
  always apply both). The first also adds the SQL functions `calendar_when`,
  `calendar_event_link` and `notification_fold`, and replaces the three trigger
  functions that move, cancel or return work.
- **No partial unread index:** the `(tenant_id, user_id, created_at)` index covers
  the count for one person.
- **Moved with a deal:** the folded notice opens the Calendar; a single one opens
  the follow-up.
- **A follow-up failed by hand** is a step ("Status changes"), so it isn't also
  reported as "Failed" when its time passes.
- **Tests:** `src/notifications/notifications.spec.ts`,
  `test/notifications.e2e-spec.ts`, `test/notifications-http.e2e-spec.ts`.

---

## 4. Data model

### `notifications` — the in-app inbox (Phase 1)

Company-owned: `id uuid` primary key, `tenant_id` → `tenants` `ON DELETE CASCADE`,
unique `(tenant_id, id)`, `tenant_isolation` policy, `created_at`.

| Column | Notes |
|---|---|
| `user_id` | the recipient; FK `(tenant_id, user_id)` → `users`, `ON DELETE CASCADE` |
| `kind` | text with a check constraint on the kinds in §5; a new kind needs a migration |
| `title`, `body` | short display text, length checks |
| `link` | relative app path, or null when there is nothing to open (deleted, or no longer visible to the recipient). Never an external URL |
| `actor_id` | FK `(tenant_id, actor_id)` → `users`, `ON DELETE SET NULL (actor_id)`; null for reminders |
| `entity_type`, `entity_id` | optional source record |
| `dedupe_key` | not null; unique `(tenant_id, user_id, dedupe_key)`. The user is already in the index, so it isn't repeated in the key |
| `item_count` | integer, default 1; raised when a bulk change is folded into one row (§5) |
| `read_at` | null = unread |
| `dismissed_at` | null = shown. Dismissing hides the row instead of deleting it; a deleted "failed" row would be added again on the next read |
| `pushed_at` | **added in Phase 2**; null = not yet claimed for push. The migration fills it for existing rows, so old notifications are never pushed |

Indexes: `(tenant_id, user_id, created_at DESC)`, partial
`(tenant_id, user_id) WHERE read_at IS NULL AND dismissed_at IS NULL`, and in Phase 2 partial
`(tenant_id) WHERE pushed_at IS NULL`. Grants: `SELECT, INSERT, UPDATE, DELETE`
to `infynix_tenant`. RLS limits rows to the company, **not to the person**, so
every inbox query must also filter `user_id = actor.user.id`.

**Dedupe keys** (`ON CONFLICT DO NOTHING` unless noted):

| Source | Key |
|---|---|
| Calendar change | `calendar:<eventId>:v<version after the write>` |
| Report remark | `report-log:<report_logs.id>`. Reports have no version; a key on the report id alone would drop every remark after the first |
| Bulk change made by a trigger | `<kind>:tx<pg_current_xact_id()>`, with `ON CONFLICT DO UPDATE SET item_count = item_count + 1` |
| Failed task or follow-up | `failed:<eventId>:<ends_at>` |
| Payment | `payment:<paymentId>:recorded`, `payment:<paymentId>:voided` |
| Reminder | `<kind>:<entityId>:<due_at>`; for reports `reports.missing:<date>` |

### `notification_switches` — the company's on/off choices (Phase 1)

| Column | Notes |
|---|---|
| `tenant_id`, `key` | primary key; `key` is a switch from §5a, checked by a constraint |
| `enabled` | boolean |
| `updated_by` | FK `(tenant_id, updated_by)` → `users`, `ON DELETE SET NULL (updated_by)` |
| `updated_at` | when it was last switched |

**No row means on**, so new companies and new switches need no seeding. Company-owned
with the `tenant_isolation` policy; grants `SELECT, INSERT, UPDATE` to
`infynix_tenant`.

### `push_subscriptions` — devices (Phase 2)

A subscription belongs to **a browser, not a cookie**: it keeps receiving after
sign-out unless it is removed. So it is tied to the session that created it, and
like `sessions` it is a **global table on the owner connection**, with no grant to
`infynix_tenant`.

| Column | Notes |
|---|---|
| `id` | uuid primary key |
| `endpoint` | **unique across all companies**: one browser, one person |
| `session_id` | FK → `sessions(id)` `ON DELETE CASCADE`. Sign-out, password reset, deactivation and account deletion all stop push with no extra code |
| `tenant_id`, `user_id` | from the `Actor`, never from the request body; both `ON DELETE CASCADE` |
| `p256dh`, `auth` | keys from `PushSubscription.toJSON()` |
| `user_agent`, `created_at`, `updated_at` | diagnostics |

Subscribing is one upsert on `endpoint` that overwrites the person, company and
session, so when someone else signs in on a shared computer and turns push on,
the device moves to them.

### `scheduled_notifications` — clock triggers (Phase 3)

Company-owned, same base columns and policy as `notifications`.

| Column | Notes |
|---|---|
| `due_at` | `timestamptz not null`: when to send |
| `kind` | reminder kinds in §5 |
| `entity_id` | the calendar event; null for the daily report row |
| `key` | not null: the event id, or `daily`. Unique `(tenant_id, kind, key)`, covering every status |
| `status` | `pending \| sent \| cancelled` |
| `sent_at` | nullable |

- **One row per reminder, updated in place:** `INSERT … ON CONFLICT (tenant_id,
  kind, key) DO UPDATE SET due_at = excluded.due_at, status = 'pending', sent_at =
  null`. Inserting a new row beside a cancelled one would hit the unique key and
  lose the reminder.
- **No stored recipients or text.** Both are read from the event when the
  reminder fires, so reassignments, edits, removed invitees and lost permissions
  are respected, including changes made by database triggers.
- Partial index `(due_at) WHERE status = 'pending'`. Grants: `SELECT, INSERT,
  UPDATE` to `infynix_tenant`.

---

## 5. Notification catalogue and triggers

**Everywhere:** the person who made the change is never notified, recipients must
be active (`users.is_active`), and the Owner gets a notification only when
directly involved or when it is addressed to the whole company (D3); payments are
the one exception (D12). A company switch that is off stops the notification for
everyone (§5a). Seeing a
record is not a reason to be notified about it.

### Action-triggered (Phase 1)

| Source | Trigger | Recipients |
|---|---|---|
| Calendar | Announcement posted, cancelled or restored; time changed | everyone who can open the Calendar |
| Calendar | Open meeting created, cancelled or restored; time or place changed | everyone who can open the Calendar |
| Calendar | Private meeting created, or person added | the people invited |
| Calendar | Private meeting cancelled or restored; time or place changed | invitees who stay, and the creator when the Owner made the change |
| Calendar | Removed from a private meeting that stays private | the people removed; no link, they can't open it any more |
| Calendar | **Upcoming** announcement or meeting deleted | same people as cancelling; no link |
| Calendar | Task or follow-up created | assignee |
| Calendar | Task or follow-up reassigned | new assignee, previous assignee (no link unless they created it), and the creator |
| Calendar | Task or follow-up step (submit, approve, reject, hold, extension, cancel request and decision, complete, reopen…), deadline or due time changed | creator and assignee |
| Calendar | Open task or follow-up deleted | assignee and creator; no link |
| Pipeline | Deal owner changed or deal unassigned, so its follow-up moves or is cancelled *(database trigger)* | new and previous assignee |
| Members | Member deleted, so their tasks return to the creator and their follow-ups are cancelled *(database trigger)* | the creator |
| Reports | Remark added or changed (not cleared) | the report's author |
| Payments | Payment recorded or voided (with the reason) | the company Owner, and the deal's owner |

- **Title and description edits** to announcements and meetings notify nobody
  (D7). Neither does a visibility switch on its own: opening a meeting drops its
  invitees, but they can still see it.
- **Deleting an ended or already cancelled event** notifies nobody.
- **Payments:** one notification when the Owner is also the deal's owner. Other
  managers aren't notified; they only see payments on their own deals. The link is
  `/payments?payment=<id>`, a new search param that opens the payment's drawer. A
  deal owner without the `payments` menu gets the notification without a link.

**How they are written**

- **`NotificationsSql` returns SQL fragments, it does not run queries.** A method
  that took `tx` would send its own statement and cost a round trip. Each
  repository write (`create`, `update`, `cancel`, `restore`, `updateTask`,
  `remove`, `updateRemarks`, and `PaymentsRepository.insertPayment` and
  `voidPayment`) adds the fragment as one more CTE.
- **Meeting recipients** come from the statement's own CTEs: `valid` in
  `CalendarRepository.create`; in `update`, `added` (invited), `dropped`
  (removed), and the current members minus `dropped` (changed).
- `calendar_event_log` and `report_logs` inserts already sit in the same
  statement. `updateRemarks` needs its log insert to return the id for the key.
- If the service rejects the write afterwards (for example `assertMembers`), the
  rollback removes the notifications too.
- **Changes made by triggers** are notified by the same trigger functions, next to
  the `calendar_event_log` insert they already do, using `app.user_id` as the
  actor. A bulk transfer can move hundreds of follow-ups in one transaction, so
  these fold into one row per person ("12 follow-ups were given to you").

### Failed tasks and follow-ups: found when the inbox is read (Phase 1)

No background job looks for these. As in Calendar (T8, F4), the failure is worked
out from the clock when someone reads.

- **When:** each inbox read (bell refresh, focus, opening the drawer) first adds
  the reader's own missing "failed" notifications, in the same statement.
- **Who:** the assignee and the creator, each on their own next read; once when
  they are the same person. Not the Owner unless they are one of the two. The
  reader must still be able to open the Calendar.
- **What counts:** not deleted, `ends_at <= now()`, and
  - tasks: `assigned`, `progress` or `failed`, or `on_hold` with an ended hold that
    was `assigned` or `progress` before (the same rule as `recordTaskFailure`)
  - follow-ups: `follow_up`, or `failed` (already saved by `lazyFail`)
- **Once per deadline:** key `failed:<eventId>:<ends_at>`. A new deadline that is
  missed as well notifies again.
- **Dated at the deadline:** `created_at = ends_at`, no actor.
- **No old backlog:** only deadlines after the Phase 1 release and within the last
  30 days.
- **No push:** the row is inserted with `pushed_at` already set (Phase 2). A push
  at the exact deadline would need the Phase 3 timer. The assignee's reminder
  before the deadline covers that need.
- **Not notified:** a deadline that was extended, or an item finished or deleted,
  before the person's next read.

**Snapshot rule:** the inbox `select` can't see rows its own statement inserts.
Combine them with the insert's `returning` rows for the page, total and unread
count; otherwise a new failure shows only on the next refresh.

### Clock-triggered (Phase 3)

A switch is checked **when the reminder fires**. While it is off, rows are still
kept up to date and marked `sent` without notifying anyone, and the `daily` report
row still moves to its next day, so switching back on works at once.

| # | Reminder | Sent at | Recipients | Skipped when firing if |
|---|---|---|---|---|
| 1 | Meeting starts soon | `starts_at − 10 min` | private: invitees and creator; open: everyone with the Calendar | cancelled, deleted or already started |
| 2 | Announcement starts soon | `starts_at − 10 min` | everyone with the Calendar | same |
| 3 | Today's report not filed | due time − 30 min, in the company timezone | active Managers and Staff with `reports` and `reports.post` who have no report for today | off day, or the day is over |
| 4 | Follow-up due | `ends_at − 15 min` | assignee | not open, deleted or past |
| 5 | Task deadline | `ends_at − 1 hour` | assignee | not assigned or in progress, deleted or past |
| 6 | Payment due soon or overdue *(Phase 4)* | to be designed | deal owner | cycle paid or rule archived |

- `starts_at` and `ends_at` are exact instants, so only the report reminder needs
  the company timezone.
- **Rows for 1, 2, 4 and 5** are upserted in the statement that creates the event
  or changes its time, and when it is restored or reopened. If the send time has
  already passed (a meeting made 5 minutes ahead), no reminder is due: set the row
  to `cancelled`, or don't create one.
- **Cancelling the row** when an event is cancelled or finished only saves a
  wake-up. Correctness comes from the check at firing time, so trigger-made
  changes need no scheduling code.
- **The report reminder has no event to create it.** Keep **one `daily` row per
  company**, written when Reports settings are saved with a due time and
  cancelled when it is cleared. When it fires, it finds who hasn't filed, then
  moves its own `due_at` to the next working day and stays `pending`. Changing
  the timezone, due time or off days recalculates it. A due time before 00:30
  sends at 00:00 that day. Companies without a due time get no reminder.
- **Payments** need their own design: due dates are computed on read, not stored
  (`payments-module.md` §4).
- **Backfill:** the Phase 3 migration creates rows for events still ahead and for
  every company that already has a due time.

## 5a. The Owner's Notifications card (Phase 1)

A **Notifications** card in Admin › System › Manage, beside Organisation and Roles
(`frontend/src/admin/components/RolesPanel.tsx`). It opens a drawer with one on/off
switch per event. Admin is Owner-only already, and the API uses
`@Can(TenantPolicy, 'administer')`. The switches apply to the **whole company**, and
all start on.

| Group | Switch | Key | Covers |
|---|---|---|---|
| Announcements | Posted | `announcements.posted` | new announcement |
| | Changed or cancelled ⚠ | `announcements.changed` | time changed, cancelled, restored, deleted |
| | Starting soon *(Phase 3)* | `announcements.soon` | reminder 2 |
| Meetings | New or invited | `meetings.invited` | open meeting created, invited, removed |
| | Changed or cancelled ⚠ | `meetings.changed` | time or place changed, cancelled, restored, deleted |
| | Starting soon *(Phase 3)* | `meetings.soon` | reminder 1 |
| Tasks | Assigned ⚠ | `tasks.assigned` | created, reassigned, returned to the creator |
| | Status changes | `tasks.status` | workflow steps, deadline changed, deleted |
| | Failed | `tasks.failed` | deadline missed |
| | Deadline soon *(Phase 3)* | `tasks.soon` | reminder 5 |
| Follow-ups | Assigned ⚠ | `followups.assigned` | created, reassigned, moved with the deal |
| | Status changes | `followups.status` | workflow steps, time changed, cancelled, deleted |
| | Failed | `followups.failed` | time missed |
| | Due soon *(Phase 3)* | `followups.soon` | reminder 4 |
| Reports | Remark added | `reports.remarked` | remark added or changed |
| | Report not filed *(Phase 3)* | `reports.missing` | reminder 3 |
| Payments | Recorded | `payments.recorded` | payment recorded |
| | Voided | `payments.voided` | payment voided |

- **⚠ switches** show a short warning when turned off, for example "People won't be
  told when a meeting is cancelled or moved."
- **Off** means no inbox row and no push. Notifications already sent stay.
- **Back on** applies from that moment; nothing missed is sent later. "Failed"
  notices are worked out on read, so they need this rule spelled out: only
  deadlines after the switch's `updated_at` count.
- **Phase 3 switches** appear only when reminders ship, so no switch does nothing.
- **No extra round trip.** `NotificationsSql` adds the check to the insert it
  already builds, and the trigger functions use the same condition:

  ```sql
  where not exists (
    select 1 from notification_switches ns
     where ns.tenant_id = $1 and ns.key = $2 and not ns.enabled)
  ```

- **One map in code** from notification kind to switch key, with a unit test that
  every kind has one.

---

## 6. Delivery architecture

### After commit: push (Phase 2)

1. The write commits, notifications included.
2. The service calls `PushService.dispatch(tenantId)` and **does not await it**;
   the response goes back at once. It catches and logs its own errors.
3. One statement on the **owner connection** (it needs `sessions` and
   `push_subscriptions`, and avoids a transaction's extra trips) claims and loads
   the work. It must filter by `tenant_id` explicitly, since RLS doesn't apply:

   ```sql
   with claimed as (
     update notifications set pushed_at = now()
      where tenant_id = $1 and pushed_at is null
     returning id, user_id, kind, title, body, link, item_count, created_at
   )
   select c.*, s.id as subscription_id, s.endpoint, s.p256dh, s.auth
     from claimed c
     join users u on u.id = c.user_id and u.is_active
     join push_subscriptions s on s.user_id = c.user_id and s.tenant_id = $1
     join sessions se on se.id = s.session_id and se.expires_at > now()
    where c.created_at > now() - interval '10 minutes'
   ```

4. Send with limited concurrency and a timeout. `404` or `410` deletes the
   subscription in one set-based statement at the end.

Claiming by `pushed_at` means the caller doesn't pass ids around, rows written by
triggers are included, and nothing is pushed twice. Services whose writes can fire
those triggers (Pipeline assignment, transfer and deal edits, Members) call
`dispatch` too. If the process stops between commit and send, the notification
is still in the inbox.

### Web Push (VAPID)

- **Dependency:** `web-push` (`AGENTS.md` lists no first-party package).
- **Env** (`backend/.env.example` and Stackshift): `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Generate once; changing them invalidates
  every subscription.
- **Endpoint check.** The server sends requests to the `endpoint` a browser
  submits, so an unchecked one lets a user aim the backend at any address. Accept
  only `https`, default port, no credentials, on an allowlist of push services:
  `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`,
  `*.notify.windows.com` (confirm against each vendor's docs when building). Match
  whole host labels, not substrings. Limit subscriptions per person (10).
- **Service worker** `frontend/public/sw.js`, root scope: `push` shows the
  notification and messages open tabs to refresh the bell; `notificationclick`
  focuses a tab or opens the link, only if it is a path on this origin.
- **Subscribing:** "Turn on push" in the bell → permission → `subscribe` →
  `POST /notifications/subscriptions`.
- **Keeping it alive:** a session lasts at most 7 days, and its subscription ends
  with it. On app load, if this browser has a subscription **and the same person
  turned it on here** (user id kept in `localStorage`), send it again quietly.
  This also covers a rotated session id and `pushsubscriptionchange`. Never do it
  for a different person.
- **Sign-out:** the server side is covered by the `session_id` cascade. The
  frontend also calls `subscription.unsubscribe()` and clears the stored user id.
- **Privacy:** push text can show on a locked screen. Private meetings push the
  title and time, not the description.

### Clock scheduler (Phase 3)

**Timer**

- `arm(dueAt)` sets one timer for the earliest known due time. Any write that
  upserts a row returns its `due_at`, and the service calls `arm` **after
  commit**; a sooner time replaces the timer. Without this, a meeting created for
  sooner than the current target would be missed.
- **Sleep at most 12 hours at a time.** Node's `setTimeout` overflows past about
  24.8 days and fires at once. Waking early for the cap just sleeps again, with no
  query, so an idle night still costs Neon nothing.
- After each run, and on startup, read the earliest `pending` `due_at` and re-arm.
  After an error, wait at least a minute, so a failing row can't spin.
- Clear the timer on shutdown.

**Processing**

1. On the owner connection, with no locks: the distinct companies that have due
   pending rows, joined to `tenants` to leave out suspended ones. The "earliest
   due" query uses the same filter; otherwise a suspended company's overdue row
   would wake the timer forever.
2. For each company, **one `TenantDb.run`, one statement:** claim due rows
   (`FOR UPDATE SKIP LOCKED LIMIT 100`), resolve current recipients, insert
   `notifications`, and mark the rows `sent` (or move the `daily` row to its next
   day). Repeat while a full batch comes back.
3. After commit, `PushService.dispatch(tenantId)`.

The claim and the update must be in the **same transaction**. Locking on the owner
connection and then updating through `TenantDb.run`, which uses another
connection, would wait on its own lock. Releasing the lock first would let
two instances send the same reminder.

A crash before commit leaves the rows pending, and they are retried on startup.
Late reminders are dropped by the "skipped if" rules in §5, not by a fixed age.
A suspended company's rows are handled the same way when it is reactivated; arm
the timer then.

**If Stackshift sleeps (N4):** the same processing function runs behind
`POST /api/v1/internal/notifications/tick`, `@Public()` but requiring a QStash
signature or a shared secret compared in constant time. After commit, each write
schedules a call for its due time instead of arming the timer. A fixed-interval
cron is the simpler fallback, but it wakes Neon on every tick.

---

## 7. API (`/api/v1/notifications`)

Every route needs a signed-in `Actor`; inbox and subscription queries also filter
`user_id = actor.user.id` in SQL.

| Method | Path | Phase | Notes |
|---|---|---|---|
| `GET` | `/notifications?page&limit&unreadOnly` | 1 | `{ items, total, unreadCount }` in one statement, correct on an empty page too; also adds the reader's "failed" notifications (§5); `limit` 1–100, default 20 |
| `PATCH` | `/notifications/:id/read` | 1 | 404 when not yours |
| `POST` | `/notifications/read` | 1 | `{ ids }` or `{ all: true }`, exactly one; one `UPDATE` |
| `DELETE` | `/notifications/:id` | 1 | dismiss one (optional): sets `dismissed_at` |
| `GET` | `/notifications/switches` | 1 | Owner only; `{ items: [{ key, enabled }] }`, every available switch, missing rows as on |
| `PATCH` | `/notifications/switches/:key` | 1 | Owner only; `{ enabled }`; one upsert; 400 for an unknown key. `updated_at` moves only when the value changes |
| `GET` | `/notifications/vapid-public-key` | 2 | `{ publicKey }` |
| `POST` | `/notifications/subscriptions` | 2 | `{ endpoint, keys: { p256dh, auth } }`; endpoint check, then upsert for this person and session |
| `DELETE` | `/notifications/subscriptions` | 2 | `{ endpoint }`; only your own |
| `POST` | `/internal/notifications/tick` | 3 | hosted-scheduler mode only |
| `GET`, `PUT` | `/notifications/preferences` | 4 | personal choices, separate from the company switches |

Response item: `{ id, kind, title, body, link, itemCount, actorId, actorName,
entityType, entityId, readAt, createdAt }`.

---

## 8. Frontend

- `frontend/src/notifications/`: `api.ts`, `lib/notifications.ts`,
  `components/NotificationsBell.tsx`, `components/NotificationsDrawer.tsx`.
- Bell in the `Header.tsx` pill (`theme | bell | Menu`) with an unread count, using
  the existing design tokens.
- The Owner's card and drawer live with the other Admin parts:
  `frontend/src/admin/components/NotificationSwitchesDrawer.tsx`. Each switch saves
  on its own and goes back if saving fails.
- **Refreshing:** every **5 minutes** while the tab is visible (the same as
  Calendar), on window focus (`refetchOnWindowFocus: true` on this query, since
  the app default is off), when the drawer opens, and on a message from the
  service worker. A 60-second poll would keep Neon awake while any tab is open,
  and each poll costs at least 4 round trips. Push covers the urgent cases.
- Mark-read is optimistic. Clicking an item marks it read and opens its `link`; an
  item without a link only marks as read.
- Permission is asked from "Turn on push", never on page load. On iOS outside the
  Home Screen, show a short note instead. The app has no web manifest yet; adding
  it to the Home Screen for push needs one (Phase 2).

---

## 9. Testing and verification

- **Unit (`vitest`, `vi.fn()`):**
  - push failure never reaches the caller, and the response doesn't wait for it
  - endpoint allowlist, including look-alike hosts such as
    `fcm.googleapis.com.evil.test`
  - timer: re-arms for a sooner row, survives a 60-day wait, waits after an error
  - next report reminder: off days, timezones, due time before 00:30
- **E2e against the real database** (`test/notifications.e2e-spec.ts`, throwaway
  company, `{ timeout: 30_000 }`):
  - tenant isolation, and a colleague can't read or mark your notifications
  - new invitees are notified on create **and** on edit; removed ones are told
  - the Owner isn't notified about a private meeting they aren't part of
  - title-only edits notify nobody; deleting an upcoming meeting does
  - two remarks on one report give two notifications
  - deal owner change and member deletion notify; a bulk transfer gives one row
    per person
  - signing out, a password reset and deactivation each stop push; a second
    person on the same browser takes over the endpoint
  - a missed task and follow-up each notify assignee and creator once, on the first
    read; not again after dismissing; again after a new missed deadline
  - recording and voiding a payment notify the Owner and the deal's owner, not the
    person who did it and not other managers
  - a switch that is off stops the notification for that company only, including
    changes made by triggers; switching "Failed" back on doesn't bring old failures
  - Managers and Staff get a 403 on the switches
  - rescheduling, and cancelling then restoring, still send the reminder once
  - two processors running together send each reminder once; suspended companies
    are skipped
- **Performance:** no emitter adds a round trip to its request, and the count
  doesn't grow with recipients (`performance.md` §5).
- **Manual:** push on desktop Chrome, Android and iOS (Home Screen); N4 after a
  quiet night.

---

## 10. Decisions to confirm

The plan is written with the recommendations below; D7–D13 are
confirmed.

| # | Question | Written into the plan |
|---|---|---|
| D1 | Inbox only, or inbox and push? | Both; inbox first (Phase 1), then push (Phase 2) |
| D2 | A new permission for the bell? | No. It is a personal inbox for every signed-in person |
| D3 | What does the Owner receive? | Only what they are directly involved in, plus what goes to the whole company (announcements, open meetings) and all payments (D12). Managers the same, without the payments |
| D4 | Per-type toggles and quiet hours? | Company-wide switches for the Owner in Phase 1 (D13). Personal ones and quiet hours in Phase 4; one personal push on/off until then |
| D5 | Retention | Keep unread; prune read or dismissed ones once `created_at` is over 30 days old (Phase 4). No sooner, or "failed" ones inside their 30-day window would come back |
| D6 | Payment due-date reminders? | Phase 4. Recorded and voided are in Phase 1 (D12) |
| D7 | Which edits to a meeting or announcement notify? | **Confirmed 2026-12-31:** time, place, cancel, restore and delete; not title or description |
| D8 | When is the report reminder sent? | **Confirmed 2026-12-31:** 30 minutes before the due time. **Changes N2**, which said at the due time |
| D9 | Does the Owner get the report reminder? | **Confirmed 2026-12-31:** no, only Managers and Staff who may post reports |
| D10 | Lead times | **Confirmed 2026-12-31:** meetings and announcements 10 min; follow-ups 15 min; tasks 1 hour |
| D11 | How are failed tasks and follow-ups notified? | **Confirmed 2026-12-31:** in the inbox, to assignee and creator, worked out when it is read; no background job, no push |
| D12 | Who is told about a payment? | **Confirmed 2026-12-31:** the company Owner and the deal's owner, when it is recorded or voided; other managers aren't |
| D13 | Can the Owner turn events off? | **Confirmed 2026-12-31:** yes, a Notifications card with a switch per event, for the whole company, all on at the start (§5a) |

## 11. Risks and gotchas

- **Shared computers:** push must stop at sign-out. Don't loosen the
  `session_id` link or the unique `endpoint`.
- **Owner connection:** push sending and the scheduler's lookup bypass RLS. Keep
  them to the statements described here, filtered by `tenant_id`.
- **Sleeping host:** a sleeping Stackshift misses due times silently. Answer N4
  before Phase 3.
- **More than one instance:** each keeps its own timer. If the instance that saved
  a sooner reminder stops, another sends it only at its next wake-up or restart.
  Fine with one instance; revisit before scaling out.
- **Trigger functions:** the follow-up and task functions were replaced by several
  later migrations. Copy the latest version before adding notifications.
- **Deleted members:** their notifications and subscriptions go with them;
  `actor_id` becomes null and shows as "Deleted user".
- **VAPID keys:** secrets, never in git.

## 12. Corrections made on 2026-12-31

| Was | Now |
|---|---|
| Sign-out needs no push cleanup "because the cookie is gone" | Subscriptions are tied to the session and one person per browser |
| Any `endpoint` accepted | Allowlist of push services |
| `enqueue(tx, …)` described as part of the same statement | SQL fragments added as CTEs; recipients from the statement's own output |
| Only `CalendarService` emits | Database-trigger changes notify too, folded for bulk changes |
| Deletes, removed invitees and previous assignees not covered | Added to the catalogue |
| Owner receives every meeting (§5) but only direct ones (D3) | D3 everywhere |
| Remark dedupe key undefined for reports, which have no version | Keyed on the log entry |
| Scheduler locked rows on one connection and updated them on another | One transaction per company |
| Timer set only at startup and after each run | Also armed after each commit; 12-hour cap |
| Cancelled reminders blocked their replacement | One row per reminder, updated in place |
| Nothing created the daily report reminder | One self-advancing row per company |
| Suspended companies and existing events not considered | Skipped; backfilled |
| 60-second polling | 5 minutes, plus focus and push |
| Bell only in Phase 3 | Inbox, bell and triggers together in Phase 1 |
