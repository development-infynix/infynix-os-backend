-- [hand-written] A move's history entry also names the payment rule the deal
-- leaves (the old pipeline's, with how many of its payments were made) and the
-- one it comes under (the new pipeline's). Otherwise crm_deal_log_change is as
-- in 20261223094033_calendar_followups.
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

  IF NEW.remarks IS DISTINCT FROM OLD.remarks THEN
    -- H3: history keeps the text being replaced.
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.id, 'remarks_updated', jsonb_build_object(
      'previous', OLD.remarks, 'cleared', NEW.remarks IS NULL), false);
  END IF;
  RETURN NULL;
END
$$;
