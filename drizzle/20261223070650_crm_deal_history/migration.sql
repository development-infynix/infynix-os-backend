CREATE TABLE "crm_deal_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"deal_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"details" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited'))
);
--> statement-breakpoint
ALTER TABLE "crm_deal_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "remarks" text;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "source_deal_id" uuid;--> statement-breakpoint
CREATE INDEX "crm_deal_logs_deal_created_idx" ON "crm_deal_logs" ("deal_id","created_at","id");--> statement-breakpoint
ALTER TABLE "crm_deal_logs" ADD CONSTRAINT "crm_deal_logs_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "crm_deal_logs" ADD CONSTRAINT "crm_deal_logs_deal_id_crm_deals_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "crm_deals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "crm_deal_logs" ADD CONSTRAINT "crm_deal_logs_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_source_deal_fk" FOREIGN KEY ("source_deal_id") REFERENCES "crm_deals"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_remarks_length" CHECK (char_length("remarks") <= 2000);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "crm_deal_logs" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("crm_deal_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("crm_deal_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
GRANT SELECT, INSERT ON "crm_deal_logs" TO "infynix_tenant";--> statement-breakpoint
-- Deal history (docs/crm-history-plan.md): written by triggers, in the same
-- statement as each change. The actor is app.user_id (set by TenantDb.run).
CREATE FUNCTION crm_deal_log_place(p_pipeline uuid, p_stage uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'pipelineId', p_pipeline, 'pipelineName', (SELECT name FROM crm_pipelines WHERE id = p_pipeline),
    'stageId', p_stage, 'stageName', (SELECT name FROM crm_pipeline_stages WHERE id = p_stage))
$$;--> statement-breakpoint
CREATE FUNCTION crm_deal_log_person(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_user IS NULL THEN 'null'::jsonb
              ELSE jsonb_build_object('id', p_user, 'name', (SELECT full_name FROM users WHERE id = p_user)) END
$$;--> statement-breakpoint
CREATE FUNCTION crm_deal_log_write(p_tenant uuid, p_deal uuid, p_action text, p_details jsonb, p_automatic boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
BEGIN
  INSERT INTO crm_deal_logs (tenant_id, deal_id, action, actor_id, actor_name, details, created_at)
  VALUES (p_tenant, p_deal, p_action, v_actor,
          (SELECT full_name FROM users WHERE id = v_actor),
          CASE WHEN p_automatic OR v_actor IS NULL THEN p_details || '{"automatic": true}'::jsonb ELSE p_details END,
          clock_timestamp());
END
$$;--> statement-breakpoint
CREATE FUNCTION crm_deal_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- Inside a foreign-key action (someone lost pipeline access or was deleted): no person chose this.
  v_auto boolean := pg_trigger_depth() > 1;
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
      PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'created', jsonb_build_object(
        'to', crm_deal_log_place(NEW.pipeline_id, NEW.stage_id),
        'owner', crm_deal_log_person(NEW.owner_id),
        'rule', NEW.assignment_source), false);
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

  IF NEW.remarks IS DISTINCT FROM OLD.remarks THEN
    -- H3: history keeps the text being replaced.
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'remarks_updated', jsonb_build_object(
      'previous', OLD.remarks, 'cleared', NEW.remarks IS NULL), false);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER crm_deal_log_insert AFTER INSERT ON crm_deals
  FOR EACH ROW EXECUTE FUNCTION crm_deal_log_change();--> statement-breakpoint
-- Reordering inside a stage changes only position, so it never fires this (H9).
CREATE TRIGGER crm_deal_log_update AFTER UPDATE OF pipeline_id, stage_id, owner_id, remarks ON crm_deals
  FOR EACH ROW
  WHEN (OLD.pipeline_id IS DISTINCT FROM NEW.pipeline_id OR OLD.stage_id IS DISTINCT FROM NEW.stage_id
        OR OLD.owner_id IS DISTINCT FROM NEW.owner_id OR OLD.remarks IS DISTINCT FROM NEW.remarks)
  EXECUTE FUNCTION crm_deal_log_change();--> statement-breakpoint
-- H7: editing a client is an edit to each of its deals.
CREATE FUNCTION crm_deal_log_client_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  v_changes jsonb := '{}'::jsonb;
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    v_changes := v_changes || jsonb_build_object('name', jsonb_build_object('from', OLD.name, 'to', NEW.name));
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    v_changes := v_changes || jsonb_build_object('email', jsonb_build_object('from', OLD.email, 'to', NEW.email));
  END IF;
  IF NEW.phone IS DISTINCT FROM OLD.phone THEN
    v_changes := v_changes || jsonb_build_object('phone', jsonb_build_object('from', OLD.phone, 'to', NEW.phone));
  END IF;
  IF NEW.custom_details IS DISTINCT FROM OLD.custom_details THEN
    v_changes := v_changes || jsonb_build_object('details', true);
  END IF;
  IF v_changes = '{}'::jsonb THEN RETURN NULL; END IF;
  INSERT INTO crm_deal_logs (tenant_id, deal_id, action, actor_id, actor_name, details, created_at)
  SELECT d.tenant_id, d.id, 'client_edited', v_actor, (SELECT full_name FROM users WHERE id = v_actor),
         jsonb_build_object('changes', v_changes), clock_timestamp()
    FROM crm_deals d WHERE d.client_id = NEW.id;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER crm_deal_log_client AFTER UPDATE OF name, email, phone, custom_details ON clients
  FOR EACH ROW EXECUTE FUNCTION crm_deal_log_client_edit();--> statement-breakpoint
-- H11: every existing deal starts with a Created entry, by whoever created it, when it was created.
INSERT INTO crm_deal_logs (tenant_id, deal_id, action, actor_id, actor_name, details, created_at)
SELECT d.tenant_id, d.id, 'created', d.created_by, u.full_name, '{"backfilled": true}'::jsonb, d.created_at
  FROM crm_deals d LEFT JOIN users u ON u.id = d.created_by;
