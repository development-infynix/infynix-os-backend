ALTER TABLE "crm_deal_logs" DROP CONSTRAINT "crm_deal_logs_action", ADD CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited', 'followup_scheduled', 'followup_rescheduled', 'followup_edited', 'followup_reassigned', 'followup_completed', 'followup_failed', 'followup_failed_reason', 'followup_cancelled', 'followup_reopened', 'followup_deleted', 'followup_moved_away', 'followup_moved_here'));--> statement-breakpoint
-- [hand-written] Follow-ups can be edited onto another deal (docs/followup-plan.md §9).
CREATE OR REPLACE FUNCTION crm_deal_log_followup() RETURNS trigger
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
