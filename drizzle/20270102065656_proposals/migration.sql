CREATE TABLE "proposal_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"details" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposal_logs_action" CHECK (action IN ('created', 'duplicated', 'edited', 'sent', 'reopened', 'accepted', 'declined', 'assigned', 'archived', 'restored'))
);
--> statement-breakpoint
ALTER TABLE "proposal_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "proposal_numbers" (
	"tenant_id" uuid,
	"year" integer,
	"value" integer NOT NULL,
	CONSTRAINT "proposal_numbers_pkey" PRIMARY KEY("tenant_id","year")
);
--> statement-breakpoint
ALTER TABLE "proposal_numbers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "proposal_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proposal_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"client_id" uuid,
	"company_id" uuid,
	"deal_id" uuid,
	"owner_id" uuid,
	"created_by" uuid,
	"buyer" jsonb NOT NULL,
	"items" jsonb DEFAULT '[]' NOT NULL,
	"pages" jsonb DEFAULT '[]' NOT NULL,
	"design" jsonb DEFAULT '{}' NOT NULL,
	"notes" text,
	"terms" text,
	"valid_until" date,
	"seal_id" uuid,
	"signature_id" uuid,
	"value_one_off" numeric(12,2) DEFAULT '0' NOT NULL,
	"value_recurring" numeric(12,2) DEFAULT '0' NOT NULL,
	"value_total" numeric(12,2) DEFAULT '0' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"version_no" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposals_kind" CHECK ("kind" in ('quote', 'proposal')),
	CONSTRAINT "proposals_status" CHECK ("status" in ('draft', 'sent', 'accepted', 'declined')),
	CONSTRAINT "proposals_title" CHECK (length(btrim("title")) between 1 and 160),
	CONSTRAINT "proposals_customer" CHECK (num_nonnulls("client_id", "company_id") <= 1),
	CONSTRAINT "proposals_buyer" CHECK (length(btrim(coalesce("buyer" ->> 'name', ''))) > 0)
);
--> statement-breakpoint
ALTER TABLE "proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "gstin" text;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "state_code" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "gstin" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "state_code" text;--> statement-breakpoint
CREATE INDEX "proposal_logs_proposal_idx" ON "proposal_logs" ("proposal_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_versions_number_key" ON "proposal_versions" ("tenant_id","proposal_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_tenant_id_id_key" ON "proposals" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_tenant_code_key" ON "proposals" ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "proposals_tenant_created_idx" ON "proposals" ("tenant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "proposals_deal_idx" ON "proposals" ("tenant_id","deal_id");--> statement-breakpoint
CREATE INDEX "proposals_client_idx" ON "proposals" ("tenant_id","client_id");--> statement-breakpoint
CREATE INDEX "proposals_company_idx" ON "proposals" ("tenant_id","company_id");--> statement-breakpoint
ALTER TABLE "proposal_logs" ADD CONSTRAINT "proposal_logs_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_logs" ADD CONSTRAINT "proposal_logs_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "proposal_logs" ADD CONSTRAINT "proposal_logs_proposal_fk" FOREIGN KEY ("tenant_id","proposal_id") REFERENCES "proposals"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_numbers" ADD CONSTRAINT "proposal_numbers_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_versions" ADD CONSTRAINT "proposal_versions_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposal_versions" ADD CONSTRAINT "proposal_versions_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "proposal_versions" ADD CONSTRAINT "proposal_versions_proposal_fk" FOREIGN KEY ("tenant_id","proposal_id") REFERENCES "proposals"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_deal_fk" FOREIGN KEY ("tenant_id","deal_id") REFERENCES "crm_deals"("tenant_id","id") ON DELETE SET NULL ("deal_id");--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "clients"("tenant_id","id") ON DELETE SET NULL ("client_id");--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "companies"("tenant_id","id") ON DELETE SET NULL ("company_id");--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_seal_fk" FOREIGN KEY ("tenant_id","seal_id") REFERENCES "organisation_images"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_signature_fk" FOREIGN KEY ("tenant_id","signature_id") REFERENCES "organisation_images"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_state_code" CHECK ("state_code" ~ '^[0-9]{2}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_state_code" CHECK ("state_code" ~ '^[0-9]{2}$');--> statement-breakpoint
ALTER TABLE "crm_deal_logs" DROP CONSTRAINT "crm_deal_logs_action", ADD CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited', 'company_edited', 'followup_scheduled', 'followup_rescheduled', 'followup_edited', 'followup_reassigned', 'followup_completed', 'followup_failed', 'followup_failed_reason', 'followup_cancelled', 'followup_reopened', 'followup_deleted', 'followup_moved_away', 'followup_moved_here', 'followup_cancel_requested', 'followup_cancel_declined', 'followup_cancel_withdrawn', 'followup_approved', 'payment_recorded', 'payment_voided', 'status_changed', 'proposal_created', 'proposal_sent', 'proposal_reopened', 'proposal_accepted', 'proposal_declined'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "proposal_logs" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("proposal_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("proposal_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "proposal_numbers" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("proposal_numbers"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("proposal_numbers"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "proposal_versions" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("proposal_versions"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("proposal_versions"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "proposals" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("proposals"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("proposals"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] The tenant role works on documents, but never changes a sent
-- version or a history entry (they only go with their document).
GRANT SELECT, INSERT, UPDATE, DELETE ON "proposals" TO "infynix_tenant";--> statement-breakpoint
GRANT SELECT, INSERT ON "proposal_versions" TO "infynix_tenant";--> statement-breakpoint
-- UPDATE only moves the time of the last "edited" entry (autosaves share one).
GRANT SELECT, INSERT, UPDATE ("created_at") ON "proposal_logs" TO "infynix_tenant";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "proposal_numbers" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] The deal's history records its documents, in the same statement.
-- Won is never set here (docs/proposals-module.md §2).
CREATE FUNCTION proposals_deal_log() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_action text;
BEGIN
  IF NEW.deal_id IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    v_action := 'proposal_created';
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    v_action := CASE NEW.status WHEN 'draft' THEN 'proposal_reopened' ELSE 'proposal_' || NEW.status END;
  ELSE
    RETURN NULL;
  END IF;
  PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, v_action, jsonb_build_object(
    'proposalId', NEW.id, 'proposalKind', NEW.kind, 'code', NEW.code, 'title', NEW.title,
    'amount', NEW.value_total::text, 'versionNo', NEW.version_no), false);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER proposals_deal_log AFTER INSERT OR UPDATE OF status ON "proposals"
  FOR EACH ROW EXECUTE FUNCTION proposals_deal_log();--> statement-breakpoint
-- [hand-written] The menu, after Pipeline, and its actions.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('proposals', 'Proposals & Quotes', 'menu', NULL, 22),
  ('proposals.create', 'Create and edit documents', 'action', 'proposals', 220),
  ('proposals.send', 'Send, and mark accepted or declined', 'action', 'proposals', 221),
  ('proposals.archive', 'Archive documents', 'action', 'proposals', 222)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- [hand-written] Existing companies get the defaults (DEFAULT_ROLE_ACTIONS):
-- both roles the menu and creating, Manager also sending and archiving.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT t."id", r."role"::member_role, ai."id"
FROM "tenants" t
CROSS JOIN (VALUES ('manager'), ('staff')) AS r("role")
JOIN "access_items" ai
  ON ai."key" IN ('proposals', 'proposals.create')
  OR (r."role" = 'manager' AND ai."key" IN ('proposals.send', 'proposals.archive'))
ON CONFLICT DO NOTHING;
