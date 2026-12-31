CREATE TABLE "notification_switches" (
	"tenant_id" uuid,
	"key" text,
	"enabled" boolean NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_switches_pkey" PRIMARY KEY("tenant_id","key"),
	CONSTRAINT "notification_switches_key" CHECK (key IN ('announcements.posted', 'announcements.changed', 'announcements.soon', 'meetings.invited', 'meetings.changed', 'meetings.soon', 'tasks.assigned', 'tasks.status', 'tasks.failed', 'tasks.soon', 'followups.assigned', 'followups.status', 'followups.failed', 'followups.soon', 'reports.remarked', 'reports.missing', 'payments.recorded', 'payments.voided'))
);
--> statement-breakpoint
ALTER TABLE "notification_switches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"link" text,
	"actor_id" uuid,
	"entity_type" text,
	"entity_id" uuid,
	"dedupe_key" text NOT NULL,
	"item_count" integer DEFAULT 1 NOT NULL,
	"read_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_kind" CHECK (kind IN ('announcements.posted', 'announcements.changed', 'announcements.soon', 'meetings.invited', 'meetings.changed', 'meetings.soon', 'tasks.assigned', 'tasks.status', 'tasks.failed', 'tasks.soon', 'followups.assigned', 'followups.status', 'followups.failed', 'followups.soon', 'reports.remarked', 'reports.missing', 'payments.recorded', 'payments.voided')),
	CONSTRAINT "notifications_title" CHECK (char_length("title") between 1 and 200),
	CONSTRAINT "notifications_body" CHECK (char_length("body") <= 500),
	CONSTRAINT "notifications_link" CHECK ("link" ~ '^/[^/\]'),
	CONSTRAINT "notifications_item_count" CHECK ("item_count" >= 1)
);
--> statement-breakpoint
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_tenant_id_id_key" ON "notifications" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedupe_key" ON "notifications" ("tenant_id","user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "notifications_user_created_idx" ON "notifications" ("tenant_id","user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "notification_switches" ADD CONSTRAINT "notification_switches_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_switches" ADD CONSTRAINT "notification_switches_updated_by_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "users"("tenant_id","id") ON DELETE SET NULL ("updated_by");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "users"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "users"("tenant_id","id") ON DELETE SET NULL ("actor_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notification_switches" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("notification_switches"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("notification_switches"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notifications" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("notifications"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("notifications"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] The app reads, writes and marks its company's notifications; switches are never deleted.
GRANT SELECT, INSERT, UPDATE, DELETE ON "notifications" TO "infynix_tenant";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "notification_switches" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] How notifications write a time, and link to a calendar item, in the company's timezone.
CREATE FUNCTION calendar_local(p_tenant uuid, p_at timestamptz) RETURNS timestamp
LANGUAGE sql STABLE AS $$
  SELECT p_at AT TIME ZONE coalesce((SELECT s.timezone FROM report_settings s WHERE s.tenant_id = p_tenant), 'Asia/Kolkata')
$$;--> statement-breakpoint
CREATE FUNCTION calendar_when(p_tenant uuid, p_at timestamptz) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT to_char(calendar_local(p_tenant, p_at), 'FMDD Mon, FMHH12:MI AM')
$$;--> statement-breakpoint
CREATE FUNCTION calendar_event_link(p_tenant uuid, p_at timestamptz, p_event uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT '/calendar?month=' || to_char(calendar_local(p_tenant, p_at), 'YYYY-MM')
      || '&date=' || to_char(calendar_local(p_tenant, p_at), 'YYYY-MM-DD') || '&event=' || p_event
$$;--> statement-breakpoint
-- A notification written by a trigger. Repeats in one transaction (a bulk
-- transfer, a deleted member's tasks) fold into one row per person and variant.
CREATE FUNCTION notification_fold(
  p_tenant uuid, p_user uuid, p_kind text, p_variant text, p_title text, p_body text, p_link text, p_event uuid, p_count integer
) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO notifications (tenant_id, user_id, kind, title, body, link, actor_id, entity_type, entity_id, dedupe_key, item_count)
  SELECT p_tenant, u.id, p_kind, p_title, left(p_body, 500), p_link,
         (SELECT a.id FROM users a WHERE a.tenant_id = p_tenant
             AND a.id = nullif(current_setting('app.user_id', true), '')::uuid),
         'calendar_event', p_event, p_kind || ':' || p_variant || ':tx' || pg_current_xact_id()::text, p_count
    FROM users u
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.is_active
     AND u.id IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid
     AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = p_tenant)
     AND NOT EXISTS (SELECT 1 FROM notification_switches s WHERE s.tenant_id = p_tenant AND s.key = p_kind AND NOT s.enabled)
  ON CONFLICT (tenant_id, user_id, dedupe_key) DO UPDATE
    SET item_count = notifications.item_count + excluded.item_count, link = '/calendar', entity_id = NULL
$$;--> statement-breakpoint
-- A follow-up goes with its deal's owner: tell who got it and who lost it.
CREATE OR REPLACE FUNCTION crm_followups_follow_owner(p_deal uuid, p_owner uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  r record;
BEGIN
  FOR r IN
    SELECT id, tenant_id, title, ends_at, assignee_id, created_by FROM calendar_events
     WHERE deal_id = p_deal AND type = 'followup' AND deleted_at IS NULL
       AND status IN ('follow_up', 'failed', 'request_cancelation')
       AND (p_owner IS NULL OR assignee_id IS DISTINCT FROM p_owner)
     FOR UPDATE
  LOOP
    IF p_owner IS NULL THEN
      UPDATE calendar_events
         SET status = 'cancelled', cancel_reason = 'Deal unassigned', previous_status = NULL, version = version + 1, updated_at = now()
       WHERE id = r.id;
      INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, to_status, reason)
      VALUES (r.tenant_id, r.id, v_actor, 'cancelled', 'cancelled', 'Deal unassigned');
      PERFORM notification_fold(r.tenant_id, r.assignee_id, 'followups.status', 'unassigned', 'Follow-up cancelled',
        r.title || ' · Deal unassigned', calendar_event_link(r.tenant_id, r.ends_at, r.id), r.id, 1);
    ELSE
      UPDATE calendar_events SET assignee_id = p_owner, version = version + 1, updated_at = now() WHERE id = r.id;
      INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, meta)
      VALUES (r.tenant_id, r.id, v_actor, 'reassigned', '{"reason": "deal owner changed"}'::jsonb);
      PERFORM notification_fold(r.tenant_id, p_owner, 'followups.assigned', 'given', 'Follow-up given to you',
        r.title || ' · due ' || calendar_when(r.tenant_id, r.ends_at), calendar_event_link(r.tenant_id, r.ends_at, r.id), r.id, 1);
      PERFORM notification_fold(r.tenant_id, r.assignee_id, 'followups.assigned', 'taken', 'Follow-up given to someone else',
        r.title, CASE WHEN r.created_by = r.assignee_id THEN calendar_event_link(r.tenant_id, r.ends_at, r.id) END, r.id, 1);
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION calendar_followups_cancel_for_deleted_assignee() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  -- The whole company is being deleted: nothing to keep.
  IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  FOR r IN
    SELECT id, tenant_id, title, ends_at, created_by FROM calendar_events e
     WHERE e.tenant_id = OLD.tenant_id AND e.assignee_id = OLD.id AND e.type = 'followup'
       AND e.deleted_at IS NULL AND e.status IN ('follow_up', 'failed', 'request_cancelation')
     FOR UPDATE
  LOOP
    UPDATE calendar_events
       SET status = 'cancelled', cancel_reason = 'Assignee removed', previous_status = NULL, version = version + 1, updated_at = now()
     WHERE id = r.id;
    INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, to_status, reason)
    VALUES (r.tenant_id, r.id, NULL, 'cancelled', 'cancelled', 'Assignee removed');
    IF r.created_by IS DISTINCT FROM OLD.id THEN
      PERFORM notification_fold(r.tenant_id, r.created_by, 'followups.status', 'removed', 'Follow-up cancelled',
        r.title || ' · ' || OLD.full_name || ' was removed', calendar_event_link(r.tenant_id, r.ends_at, r.id), r.id, 1);
    END IF;
  END LOOP;
  RETURN OLD;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "calendar_tasks_return_to_creator"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  FOR r IN
    SELECT e.id, e.tenant_id, e.title, e.ends_at, e.created_by FROM calendar_events e
     WHERE e.tenant_id = OLD.tenant_id AND e.assignee_id = OLD.id AND e.type = 'task'
       AND e.deleted_at IS NULL
       AND e.status IN ('assigned', 'progress', 'on_review', 'on_hold', 'request_cancelation', 'failed')
       AND e.created_by IS NOT NULL AND e.created_by <> OLD.id
       AND EXISTS (SELECT 1 FROM users c WHERE c.tenant_id = e.tenant_id AND c.id = e.created_by)
     FOR UPDATE
  LOOP
    UPDATE calendar_events
       SET assignee_id = r.created_by, status = 'assigned', previous_status = NULL,
           hold_reason = NULL, hold_until = NULL, extension_until = NULL, extension_reason = NULL,
           cancel_reason = NULL, reject_count = 0, version = version + 1, updated_at = now()
     WHERE id = r.id;
    INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, to_status, meta)
    VALUES (r.tenant_id, r.id, NULL, 'reassigned', 'assigned', '{"reason": "assignee deleted"}'::jsonb);
    PERFORM notification_fold(r.tenant_id, r.created_by, 'tasks.assigned', 'returned', 'Task back with you',
      r.title || ' · ' || OLD.full_name || ' was removed', calendar_event_link(r.tenant_id, r.ends_at, r.id), r.id, 1);
  END LOOP;
  RETURN OLD;
END
$$;
