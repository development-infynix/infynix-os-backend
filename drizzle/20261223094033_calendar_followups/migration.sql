ALTER TABLE "calendar_events" ADD COLUMN "deal_id" uuid;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "failed_reason" text;--> statement-breakpoint
CREATE INDEX "calendar_events_deal_idx" ON "calendar_events" ("deal_id");--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_deal_id_crm_deals_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "crm_deals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_followup_deal" CHECK (("type" = 'followup') = ("deal_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_failed_reason" CHECK ("type" = 'followup' OR "failed_reason" IS NULL);--> statement-breakpoint
ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_type_valid", ADD CONSTRAINT "calendar_events_type_valid" CHECK ("type" IN ('announcement', 'meeting', 'task', 'followup'));--> statement-breakpoint
ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_status_valid", ADD CONSTRAINT "calendar_events_status_valid" CHECK ((
        ("type" IN ('announcement', 'meeting') AND "status" IN ('scheduled', 'cancelled'))
        OR ("type" = 'task' AND "status" IN (
          'assigned', 'progress', 'on_review', 'on_hold', 'request_cancelation', 'cancelled', 'failed', 'completed'
        ))
        OR ("type" = 'followup' AND "status" IN ('follow_up', 'completed', 'failed', 'cancelled'))
      ));--> statement-breakpoint
ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_type_shape", ADD CONSTRAINT "calendar_events_type_shape" CHECK ((
        ("type" = 'announcement' AND "description" IS NOT NULL
          AND "location" IS NULL AND "visibility" IS NULL AND "priority" IS NULL)
        OR ("type" = 'meeting' AND "location" IS NOT NULL
          AND "visibility" IN ('open', 'private') AND "priority" IS NULL)
        OR ("type" = 'task' AND "location" IS NULL AND "visibility" IS NULL
          AND "priority" IN ('low', 'medium', 'high', 'urgent'))
        OR ("type" = 'followup' AND "location" IS NULL AND "visibility" IS NULL
          AND "priority" IS NULL)
      ));--> statement-breakpoint
ALTER TABLE "crm_deal_logs" DROP CONSTRAINT "crm_deal_logs_action", ADD CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited', 'followup_scheduled', 'followup_rescheduled', 'followup_edited', 'followup_reassigned', 'followup_completed', 'followup_failed', 'followup_failed_reason', 'followup_cancelled', 'followup_reopened', 'followup_deleted'));
--> statement-breakpoint
-- [hand-written] Follow-ups (docs/followup-plan.md).
-- F8: Calendar › Create follow-ups, on for Manager and Staff where they have Calendar.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('calendar.followup', 'Create follow-ups', 'action', 'calendar', 304)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label", "kind" = excluded."kind", "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order", "is_active" = true, "updated_at" = now();--> statement-breakpoint
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT ra."tenant_id", ra."role", ai."id"
  FROM "role_access" ra
  JOIN "access_items" menu ON menu."id" = ra."access_item_id" AND menu."key" = 'calendar'
  JOIN "access_items" ai ON ai."key" = 'calendar.followup'
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- F11, F15: a deal's open follow-ups move to its new owner, or are cancelled when it has none.
CREATE FUNCTION crm_followups_follow_owner(p_deal uuid, p_owner uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF p_owner IS NULL THEN
    WITH c AS (
      UPDATE calendar_events
         SET status = 'cancelled', cancel_reason = 'Deal unassigned', version = version + 1, updated_at = now()
       WHERE deal_id = p_deal AND type = 'followup' AND deleted_at IS NULL AND status IN ('follow_up', 'failed')
      RETURNING id, tenant_id
    )
    INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, to_status, reason)
    SELECT tenant_id, id, v_actor, 'cancelled', 'cancelled', 'Deal unassigned' FROM c;
  ELSE
    WITH m AS (
      UPDATE calendar_events
         SET assignee_id = p_owner, version = version + 1, updated_at = now()
       WHERE deal_id = p_deal AND type = 'followup' AND deleted_at IS NULL AND status IN ('follow_up', 'failed')
         AND assignee_id IS DISTINCT FROM p_owner
      RETURNING id, tenant_id
    )
    INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, meta)
    SELECT tenant_id, id, v_actor, 'reassigned', '{"reason": "deal owner changed"}'::jsonb FROM m;
  END IF;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION crm_deal_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- Inside a foreign-key action (someone lost pipeline access or was deleted): no person chose this.
  v_auto boolean := pg_trigger_depth() > 1;
  v_origin text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source_deal_id IS NOT NULL THEN
      -- Add to another pipeline (H1): the new deal starts its own history; the original only notes it.
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'copied_from', jsonb_build_object(
        'from', (SELECT crm_deal_log_place(s.pipeline_id, s.stage_id) FROM crm_deals s WHERE s.id = NEW.source_deal_id),
        'sourceDealId', NEW.source_deal_id,
        'to', crm_deal_log_place(NEW.pipeline_id, NEW.stage_id),
        'owner', crm_deal_log_person(NEW.owner_id),
        'rule', NEW.assignment_source), false);
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.source_deal_id, 'added_to_pipeline', jsonb_build_object(
        'to', crm_deal_log_place(NEW.pipeline_id, NEW.stage_id),
        'newDealId', NEW.id), false);
    ELSE
      -- Where it came from: set for this statement by the add (form, clients or import).
      v_origin := nullif(current_setting('app.deal_origin', true), '');
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'created', jsonb_build_object(
        'to', crm_deal_log_place(NEW.pipeline_id, NEW.stage_id),
        'owner', crm_deal_log_person(NEW.owner_id),
        'rule', NEW.assignment_source,
        'origin', v_origin,
        'importName', CASE WHEN v_origin = 'import' THEN
          (SELECT ci.name FROM clients c JOIN client_imports ci ON ci.id = c.import_id WHERE c.id = NEW.client_id) END), false);
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.pipeline_id IS DISTINCT FROM OLD.pipeline_id THEN
    -- Move (H1): the same deal continues; the target's rule may change its owner on the way.
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'moved', jsonb_build_object(
      'from', crm_deal_log_place(OLD.pipeline_id, OLD.stage_id),
      'to', crm_deal_log_place(NEW.pipeline_id, NEW.stage_id),
      'ownerFrom', crm_deal_log_person(OLD.owner_id),
      'owner', crm_deal_log_person(NEW.owner_id),
      'rule', NEW.assignment_source), false);
  ELSE
    IF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'stage_changed', jsonb_build_object(
        'from', crm_deal_log_place(OLD.pipeline_id, OLD.stage_id),
        'to', crm_deal_log_place(NEW.pipeline_id, NEW.stage_id)), v_auto);
    END IF;
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'owner_changed', jsonb_build_object(
        'from', crm_deal_log_person(OLD.owner_id),
        'to', crm_deal_log_person(NEW.owner_id),
        'source', CASE WHEN v_auto THEN 'access_removed' ELSE NEW.assignment_source END), v_auto);
    END IF;
  END IF;

  -- F11, F15: open follow-ups follow the deal's owner, or are cancelled when it has none.
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    PERFORM crm_followups_follow_owner(NEW.id, NEW.owner_id);
  END IF;

  IF NEW.remarks IS DISTINCT FROM OLD.remarks THEN
    -- H3: history keeps the text being replaced.
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'remarks_updated', jsonb_build_object(
      'previous', OLD.remarks, 'cleared', NEW.remarks IS NULL), false);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
-- F10: every step of a follow-up is written into its deal's history, in the same statement.
CREATE FUNCTION crm_deal_log_followup() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- Inside another trigger (the deal's owner changed, or the assignee was deleted): no one chose this directly.
  v_auto boolean := pg_trigger_depth() > 1;
  v_base jsonb := jsonb_build_object('eventId', NEW.id, 'title', NEW.title, 'dueAt', NEW.ends_at);
BEGIN
  IF NEW.deal_id IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_scheduled',
      v_base || jsonb_build_object('assignee', crm_deal_log_person(NEW.assignee_id), 'notes', NEW.description), false);
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_deleted', v_base, false);
    RETURN NULL;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'completed' THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_completed',
        v_base || jsonb_build_object('remarks', NEW.completion_remarks), v_auto);
    ELSIF NEW.status = 'failed' AND NEW.failed_reason IS NULL THEN
      -- F4: the clock failed it; saved lazily, but dated when it actually failed.
      INSERT INTO crm_deal_logs (tenant_id, deal_id, action, actor_id, actor_name, details, created_at)
      VALUES (NEW.tenant_id, NEW.deal_id, 'followup_failed', NULL, NULL,
              v_base || '{"automatic": true}'::jsonb, NEW.ends_at);
    ELSIF NEW.status = 'failed' THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_failed',
        v_base || jsonb_build_object('reason', NEW.failed_reason), v_auto);
    ELSIF NEW.status = 'cancelled' THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_cancelled',
        v_base || jsonb_build_object('reason', NEW.cancel_reason), v_auto);
    ELSIF NEW.status = 'follow_up' AND OLD.status IN ('completed', 'cancelled') THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_reopened', v_base, v_auto);
    ELSIF NEW.status = 'follow_up' THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_rescheduled',
        v_base || jsonb_build_object('from', OLD.ends_at), v_auto);
    END IF;
  ELSIF NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_rescheduled',
      v_base || jsonb_build_object('from', OLD.ends_at), v_auto);
  END IF;

  IF NEW.status = 'failed' AND OLD.status = 'failed' AND NEW.failed_reason IS DISTINCT FROM OLD.failed_reason THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_failed_reason',
      v_base || jsonb_build_object('reason', NEW.failed_reason), v_auto);
  END IF;
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_reassigned',
      v_base || jsonb_build_object('from', crm_deal_log_person(OLD.assignee_id), 'to', crm_deal_log_person(NEW.assignee_id)), v_auto);
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.description IS DISTINCT FROM OLD.description THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_edited',
      v_base || jsonb_build_object('fields', to_jsonb(array_remove(array[
        CASE WHEN NEW.title IS DISTINCT FROM OLD.title THEN 'title' END,
        CASE WHEN NEW.description IS DISTINCT FROM OLD.description THEN 'notes' END], NULL))), v_auto);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER crm_deal_log_followup AFTER INSERT OR UPDATE ON calendar_events
  FOR EACH ROW WHEN (NEW.type = 'followup') EXECUTE FUNCTION crm_deal_log_followup();--> statement-breakpoint
-- F12: a deleted assignee's open follow-ups are cancelled (tasks go back to their creator instead).
CREATE FUNCTION calendar_followups_cancel_for_deleted_assignee() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- The whole company is being deleted: nothing to keep.
  IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  WITH c AS (
    UPDATE calendar_events e
       SET status = 'cancelled', cancel_reason = 'Assignee removed', version = e.version + 1, updated_at = now()
     WHERE e.tenant_id = OLD.tenant_id AND e.assignee_id = OLD.id AND e.type = 'followup'
       AND e.deleted_at IS NULL AND e.status IN ('follow_up', 'failed')
    RETURNING e.id, e.tenant_id
  )
  INSERT INTO calendar_event_log (tenant_id, event_id, actor_id, action, to_status, reason)
  SELECT tenant_id, id, NULL, 'cancelled', 'cancelled', 'Assignee removed' FROM c;
  RETURN OLD;
END
$$;--> statement-breakpoint
CREATE TRIGGER users_cancel_calendar_followups BEFORE DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION calendar_followups_cancel_for_deleted_assignee();
