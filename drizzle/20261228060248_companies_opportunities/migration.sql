CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"website" text,
	"domain" text GENERATED ALWAYS AS (lower(nullif(regexp_replace(btrim(website), '^([a-z][a-z0-9+.-]*://)?(www\.)?([^/?#:]+).*$', '\3', 'i'), ''))) STORED,
	"email" text,
	"phone" text,
	"custom_details" jsonb DEFAULT '{}' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "companies_name_not_blank" CHECK (length(btrim("name")) > 0)
);
--> statement-breakpoint
ALTER TABLE "companies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "kind" text DEFAULT 'client' NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD COLUMN "company_id" uuid;--> statement-breakpoint
ALTER TABLE "crm_pipelines" ADD COLUMN "kind" text DEFAULT 'client' NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_deals" ALTER COLUMN "client_id" DROP NOT NULL;--> statement-breakpoint
DROP INDEX "crm_deals_tenant_pipeline_client_key";--> statement-breakpoint
CREATE UNIQUE INDEX "crm_deals_tenant_pipeline_client_key" ON "crm_deals" ("tenant_id","pipeline_id","client_id") WHERE kind = 'client';--> statement-breakpoint
CREATE INDEX "companies_tenant_id_idx" ON "companies" ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_tenant_id_id_key" ON "companies" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_tenant_domain_key" ON "companies" ("tenant_id","domain") WHERE "domain" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_tenant_email_key" ON "companies" ("tenant_id",lower(btrim("email"))) WHERE "email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_tenant_phone_key" ON "companies" ("tenant_id",regexp_replace("phone", '\D', '', 'g')) WHERE regexp_replace("phone", '\D', '', 'g') <> '';--> statement-breakpoint
CREATE INDEX "companies_tenant_name_idx" ON "companies" ("tenant_id",lower(btrim("name")));--> statement-breakpoint
CREATE INDEX "crm_deals_company_id_idx" ON "crm_deals" ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_deals_tenant_pipeline_company_key" ON "crm_deals" ("tenant_id","pipeline_id","company_id") WHERE kind = 'company';--> statement-breakpoint
CREATE UNIQUE INDEX "crm_pipelines_tenant_id_kind_key" ON "crm_pipelines" ("tenant_id","id","kind");--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_pipeline_kind_fk" FOREIGN KEY ("tenant_id","pipeline_id","kind") REFERENCES "crm_pipelines"("tenant_id","id","kind");--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "companies"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_subject" CHECK ((kind = 'client' AND client_id IS NOT NULL AND company_id IS NULL) OR (kind = 'company' AND company_id IS NOT NULL AND client_id IS NULL));--> statement-breakpoint
ALTER TABLE "crm_pipelines" ADD CONSTRAINT "crm_pipelines_kind" CHECK (kind IN ('client', 'company'));--> statement-breakpoint
ALTER TABLE "crm_deal_logs" DROP CONSTRAINT "crm_deal_logs_action", ADD CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited', 'company_edited', 'followup_scheduled', 'followup_rescheduled', 'followup_edited', 'followup_reassigned', 'followup_completed', 'followup_failed', 'followup_failed_reason', 'followup_cancelled', 'followup_reopened', 'followup_deleted', 'followup_moved_away', 'followup_moved_here', 'followup_cancel_requested', 'followup_cancel_declined', 'followup_cancel_withdrawn', 'followup_approved'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "companies" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("companies"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("companies"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] Company-scoped work runs through TenantDb (role infynix_tenant).
GRANT SELECT, INSERT, UPDATE, DELETE ON "companies" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] Editing a company is an edit to each of its opportunities
-- (as crm_deal_log_client_edit does for clients, Part 5 H7).
CREATE FUNCTION crm_deal_log_company_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  v_changes jsonb := '{}'::jsonb;
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    v_changes := v_changes || jsonb_build_object('name', jsonb_build_object('from', OLD.name, 'to', NEW.name));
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
$$;--> statement-breakpoint
CREATE TRIGGER crm_deal_log_company AFTER UPDATE OF name, website, email, phone, custom_details ON companies
  FOR EACH ROW EXECUTE FUNCTION crm_deal_log_company_edit();--> statement-breakpoint
-- [hand-written] The Companies menu and its actions (docs/pipeline-module.md Part 7),
-- and the CRM menu's new name: Pipeline (the key stays crm).
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('companies', 'Companies', 'menu', NULL, 15),
  ('companies.add', 'Add companies', 'action', 'companies', 150),
  ('companies.delete', 'Delete/edit companies', 'action', 'companies', 151),
  ('companies.select', 'Select actions', 'action', 'companies', 152)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
UPDATE "access_items" SET "label" = 'Pipeline', "updated_at" = now() WHERE "key" = 'crm';--> statement-breakpoint
-- [hand-written] Existing companies: Manager and Staff get the menu and its
-- actions, the same defaults as clients.* (DEFAULT_ROLE_ACTIONS).
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT t."id", r."role"::member_role, ai."id"
FROM "tenants" t
CROSS JOIN (VALUES ('manager'), ('staff')) AS r("role")
JOIN "access_items" ai ON ai."key" IN ('companies', 'companies.add', 'companies.delete', 'companies.select')
ON CONFLICT DO NOTHING;
