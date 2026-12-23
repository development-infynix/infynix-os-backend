-- Deal history: record where an added deal came from (docs/crm-history-plan.md §8).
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

  IF NEW.remarks IS DISTINCT FROM OLD.remarks THEN
    -- H3: history keeps the text being replaced.
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'remarks_updated', jsonb_build_object(
      'previous', OLD.remarks, 'cleared', NEW.remarks IS NULL), false);
  END IF;
  RETURN NULL;
END
$$;
