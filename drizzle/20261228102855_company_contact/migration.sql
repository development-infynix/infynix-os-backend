-- [hand-edited] Added nullable, filled, then made required: a database that
-- already has companies gets "Not set" for them (edit to fix), instead of failing.
ALTER TABLE "companies" ADD COLUMN "contact_name" text;--> statement-breakpoint
UPDATE "companies" SET "contact_name" = 'Not set' WHERE "contact_name" IS NULL OR btrim("contact_name") = '';--> statement-breakpoint
ALTER TABLE "companies" ALTER COLUMN "contact_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_contact_name_not_blank" CHECK (length(btrim("contact_name")) > 0);--> statement-breakpoint
-- [hand-written] Opportunity history also records a change of contact person.
CREATE OR REPLACE FUNCTION crm_deal_log_company_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  v_changes jsonb := '{}'::jsonb;
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    v_changes := v_changes || jsonb_build_object('name', jsonb_build_object('from', OLD.name, 'to', NEW.name));
  END IF;
  IF NEW.contact_name IS DISTINCT FROM OLD.contact_name THEN
    v_changes := v_changes || jsonb_build_object('contactName', jsonb_build_object('from', OLD.contact_name, 'to', NEW.contact_name));
  END IF;
  IF NEW.website IS DISTINCT FROM OLD.website THEN
    v_changes := v_changes || jsonb_build_object('website', jsonb_build_object('from', OLD.website, 'to', NEW.website));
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
  SELECT d.tenant_id, d.id, 'company_edited', v_actor, (SELECT full_name FROM users WHERE id = v_actor),
         jsonb_build_object('changes', v_changes), clock_timestamp()
    FROM crm_deals d WHERE d.company_id = NEW.id;
  RETURN NULL;
END
$$;
