ALTER TABLE "calendar_events" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "status" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "status_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "status_changed_by" uuid;--> statement-breakpoint
ALTER TABLE "crm_pipelines" ADD COLUMN "status_permissions" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_pipelines" ADD COLUMN "stale_days" smallint;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_status_changed_by_users_id_fkey" FOREIGN KEY ("status_changed_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_outcome" CHECK ("outcome" IS NULL OR ("type" = 'followup' AND "outcome" = 'no_answer'));--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_status" CHECK ("status" in ('new', 'active', 'no_answer', 'on_hold', 'qualified', 'won', 'lost', 'disqualified', 'reopened'));--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_status_reason_length" CHECK (char_length("status_reason") <= 500);--> statement-breakpoint
ALTER TABLE "crm_pipelines" ADD CONSTRAINT "crm_pipelines_stale_days" CHECK ("stale_days" is null or "stale_days" between 1 and 365);--> statement-breakpoint
ALTER TABLE "crm_deal_logs" DROP CONSTRAINT "crm_deal_logs_action", ADD CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited', 'company_edited', 'followup_scheduled', 'followup_rescheduled', 'followup_edited', 'followup_reassigned', 'followup_completed', 'followup_failed', 'followup_failed_reason', 'followup_cancelled', 'followup_reopened', 'followup_deleted', 'followup_moved_away', 'followup_moved_here', 'followup_cancel_requested', 'followup_cancel_declined', 'followup_cancel_withdrawn', 'followup_approved', 'payment_recorded', 'payment_voided', 'status_changed'));
--> statement-breakpoint
-- [hand-written] Deal statuses (docs/pipeline-qualification-plan.md §3).
-- Backfill: deals someone has worked on (remarks, a stage move, a move to
-- another pipeline, an approved follow-up) are Active; the rest stay New.
UPDATE "crm_deals" d SET "status" = 'active'
 WHERE d."remarks" IS NOT NULL
    OR EXISTS (SELECT 1 FROM "crm_deal_logs" l WHERE l."deal_id" = d."id"
                AND l."action" IN ('stage_changed', 'moved', 'remarks_updated', 'followup_approved'));--> statement-breakpoint
-- New turns Active on the first remarks or stage move (or a move to another pipeline).
CREATE FUNCTION crm_deals_status_auto() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'new' AND NEW.status = 'new' AND (
       (NEW.remarks IS NOT NULL AND NEW.remarks IS DISTINCT FROM OLD.remarks)
    OR NEW.stage_id IS DISTINCT FROM OLD.stage_id
    OR NEW.pipeline_id IS DISTINCT FROM OLD.pipeline_id) THEN
    NEW.status := 'active';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER crm_deals_status_auto BEFORE UPDATE OF remarks, stage_id, pipeline_id ON "crm_deals"
  FOR EACH ROW EXECUTE FUNCTION crm_deals_status_auto();--> statement-breakpoint
-- A follow-up that ends moves the deal's status (Q11, Q12): approved with No
-- answer → No answer; approved otherwise → Active (from New, No answer, On
-- hold or Reopened; Active and Qualified stay); cancelled or deleted → Active
-- from New. Closed deals are never touched (they can't have an open follow-up).
CREATE FUNCTION crm_deal_status_from_followup() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deal_id IS NULL THEN RETURN NULL; END IF;
  IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' AND NEW.deleted_at IS NULL THEN
    UPDATE crm_deals SET status = CASE
        WHEN NEW.outcome = 'no_answer' THEN 'no_answer'
        WHEN status IN ('new', 'no_answer', 'on_hold', 'reopened') THEN 'active'
        ELSE status END
     WHERE id = NEW.deal_id AND status NOT IN ('won', 'lost', 'disqualified');
  ELSIF (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
     OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL) THEN
    UPDATE crm_deals SET status = 'active' WHERE id = NEW.deal_id AND status = 'new';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER crm_deal_status_from_followup AFTER UPDATE OF status, deleted_at ON "calendar_events"
  FOR EACH ROW WHEN (NEW.type = 'followup') EXECUTE FUNCTION crm_deal_status_from_followup();--> statement-breakpoint
-- A closed deal (won, lost, disqualified) can't get a follow-up: none is
-- created, moved onto it or reopened on it. Reopen the deal first.
CREATE FUNCTION calendar_followup_open_deal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deleted_at IS NULL AND NEW.status IN ('follow_up', 'failed', 'request_cancelation', 'completed')
     AND (TG_OP = 'INSERT' OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
          OR OLD.status NOT IN ('follow_up', 'failed', 'request_cancelation', 'completed'))
     AND EXISTS (SELECT 1 FROM crm_deals d WHERE d.id = NEW.deal_id AND d.status IN ('won', 'lost', 'disqualified')) THEN
    RAISE EXCEPTION 'This deal is closed. Reopen it before scheduling a follow-up.'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'calendar_followup_open_deal';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER calendar_followup_open_deal BEFORE INSERT OR UPDATE OF status, deal_id ON "calendar_events"
  FOR EACH ROW WHEN (NEW.type = 'followup') EXECUTE FUNCTION calendar_followup_open_deal();--> statement-breakpoint
-- The history trigger also fires when a status is chosen by hand.
DROP TRIGGER crm_deal_log_update ON crm_deals;--> statement-breakpoint
CREATE TRIGGER crm_deal_log_update AFTER UPDATE OF pipeline_id, stage_id, owner_id, remarks, status_changed_at ON crm_deals
  FOR EACH ROW
  WHEN (OLD.pipeline_id IS DISTINCT FROM NEW.pipeline_id OR OLD.stage_id IS DISTINCT FROM NEW.stage_id
        OR OLD.owner_id IS DISTINCT FROM NEW.owner_id OR OLD.remarks IS DISTINCT FROM NEW.remarks
        OR OLD.status_changed_at IS DISTINCT FROM NEW.status_changed_at)
  EXECUTE FUNCTION crm_deal_log_change();--> statement-breakpoint
-- History: a status chosen by hand is logged (crm_deal_log_change as in
-- 20261229070636_deal_move_payment_rule, plus status_changed); follow-up
-- entries carry the No answer outcome (crm_deal_log_followup as in
-- 20261223113233_followup_approved, plus outcome).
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
      'rule', NEW.assignment_source,
      -- The deal leaves the old pipeline's payment rule (with how much of it was paid)
      -- and comes under the new pipeline's, if either has one in use.
      'paymentRuleFrom', (SELECT jsonb_build_object('id', r.id, 'title', r.title, 'cycleCount', r.cycle_count,
                                   'paid', (SELECT count(*) FROM payments p
                                             WHERE p.rule_id = r.id AND p.deal_id = NEW.id AND p.voided_at IS NULL))
                            FROM payment_rules r WHERE r.pipeline_id = OLD.pipeline_id AND r.status = 'active'),
      'paymentRuleTo', (SELECT jsonb_build_object('id', r.id, 'title', r.title, 'cycleCount', r.cycle_count)
                          FROM payment_rules r WHERE r.pipeline_id = NEW.pipeline_id AND r.status = 'active')), false);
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

  -- A status chosen by hand (docs/pipeline-qualification-plan.md §3): the API
  -- stamps status_changed_at, so changes the app makes (New → Active, a
  -- follow-up's outcome) aren't logged twice.
  IF NEW.status_changed_at IS DISTINCT FROM OLD.status_changed_at THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'status_changed', jsonb_build_object(
      'from', OLD.status, 'to', NEW.status, 'reason', NEW.status_reason), false);
  END IF;

  IF NEW.remarks IS DISTINCT FROM OLD.remarks THEN
    -- H3: history keeps the text being replaced.
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'remarks_updated', jsonb_build_object(
      'previous', OLD.remarks, 'cleared', NEW.remarks IS NULL), false);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION crm_deal_log_followup() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- Inside another trigger (the deal's owner changed, or the assignee was deleted): no one chose this directly.
  v_auto boolean := pg_trigger_depth() > 1;
  -- outcome: 'no_answer' when the assignee reported no answer (left out otherwise).
  v_base jsonb := jsonb_strip_nulls(jsonb_build_object('eventId', NEW.id, 'title', NEW.title, 'dueAt', NEW.ends_at, 'outcome', NEW.outcome));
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

  -- Edited onto another deal (same flow as creating): each deal's history says so.
  IF NEW.deal_id IS DISTINCT FROM OLD.deal_id THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, OLD.deal_id, 'followup_moved_away',
      v_base || jsonb_build_object('toClient',
        (SELECT c.name FROM crm_deals d JOIN clients c ON c.id = d.client_id WHERE d.id = NEW.deal_id)), v_auto);
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_moved_here',
      v_base || jsonb_build_object(
        'fromClient', (SELECT c.name FROM crm_deals d JOIN clients c ON c.id = d.client_id WHERE d.id = OLD.deal_id),
        'assignee', crm_deal_log_person(NEW.assignee_id), 'notes', NEW.description), v_auto);
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'request_cancelation' THEN
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_cancel_requested',
        v_base || jsonb_build_object('reason', NEW.cancel_reason), v_auto);
    ELSIF OLD.status = 'request_cancelation' AND NEW.status IN ('follow_up', 'failed') THEN
      -- The assignee took it back, or the creator / Owner said no.
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id,
        CASE WHEN nullif(current_setting('app.user_id', true), '')::uuid = NEW.assignee_id
             THEN 'followup_cancel_withdrawn' ELSE 'followup_cancel_declined' END,
        v_base || jsonb_build_object('reason', OLD.cancel_reason), v_auto);
    ELSIF NEW.status = 'approved' THEN
      -- The follow-up ends: its notes and outcome stay on the deal.
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_approved',
        v_base || jsonb_build_object('assignee', crm_deal_log_person(NEW.assignee_id),
          'notes', NEW.description, 'remarks', NEW.completion_remarks), v_auto);
    ELSIF NEW.status = 'completed' THEN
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
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'followup_reopened',
        v_base || jsonb_build_object('reason', NEW.reopen_reason), v_auto);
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
  -- On a move to another deal, the new deal's entry already names the assignee.
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id AND NEW.deal_id IS NOT DISTINCT FROM OLD.deal_id THEN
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
$$;
