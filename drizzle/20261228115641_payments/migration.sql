CREATE TABLE "payment_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"title" text NOT NULL,
	"amount" numeric(12,2) NOT NULL,
	"method" text DEFAULT 'any' NOT NULL,
	"cycle_count" smallint DEFAULT 1 NOT NULL,
	"cycle_days" smallint DEFAULT 30 NOT NULL,
	"anchor" text DEFAULT 'pipeline' NOT NULL,
	"start_date" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"remarks" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	CONSTRAINT "payment_rules_title" CHECK (length(btrim("title")) between 1 and 120),
	CONSTRAINT "payment_rules_amount" CHECK ("amount" > 0),
	CONSTRAINT "payment_rules_method" CHECK (method IN ('any', 'upi', 'bank_transfer', 'cash', 'card', 'net_banking')),
	CONSTRAINT "payment_rules_cycle_count" CHECK ("cycle_count" between 1 and 60),
	CONSTRAINT "payment_rules_cycle_days" CHECK ("cycle_days" between 1 and 365),
	CONSTRAINT "payment_rules_anchor" CHECK ("anchor" in ('pipeline', 'deal_joined')),
	CONSTRAINT "payment_rules_status" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "payment_rules_remarks" CHECK (char_length("remarks") <= 1000),
	CONSTRAINT "payment_rules_archived" CHECK (("status" = 'archived') = ("archived_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "payment_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"deal_id" uuid,
	"client_id" uuid,
	"company_id" uuid,
	"pipeline_id" uuid,
	"subject_name" text NOT NULL,
	"rule_id" uuid,
	"cycle_no" smallint,
	"title" text NOT NULL,
	"amount" numeric(12,2) NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"paid_on" date NOT NULL,
	"remarks" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "payments_title" CHECK (length(btrim("title")) between 1 and 120),
	CONSTRAINT "payments_amount" CHECK ("amount" > 0),
	CONSTRAINT "payments_method" CHECK (method IN ('upi', 'bank_transfer', 'cash', 'card', 'net_banking')),
	CONSTRAINT "payments_rule_cycle" CHECK ("rule_id" is null or "cycle_no" is not null),
	CONSTRAINT "payments_cycle_no" CHECK ("cycle_no" between 1 and 60),
	CONSTRAINT "payments_reference" CHECK (char_length("reference") <= 100),
	CONSTRAINT "payments_remarks" CHECK (char_length("remarks") <= 1000),
	CONSTRAINT "payments_void" CHECK (("voided_at" is null) = ("void_reason" is null) and char_length("void_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- [hand-edited] Added empty, filled from each deal's last move (else when it was
-- created), then given its default and made required.
ALTER TABLE "crm_deals" ADD COLUMN "pipeline_joined_at" timestamp with time zone;--> statement-breakpoint
UPDATE "crm_deals" d SET "pipeline_joined_at" = coalesce(
  (SELECT max(l."created_at") FROM "crm_deal_logs" l WHERE l."deal_id" = d."id" AND l."action" = 'moved'),
  d."created_at");--> statement-breakpoint
ALTER TABLE "crm_deals" ALTER COLUMN "pipeline_joined_at" SET DEFAULT now(), ALTER COLUMN "pipeline_joined_at" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "crm_deals_tenant_id_id_key" ON "crm_deals" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_rules_tenant_id_id_key" ON "payment_rules" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_rules_active_pipeline_key" ON "payment_rules" ("tenant_id","pipeline_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "payment_rules_pipeline_idx" ON "payment_rules" ("pipeline_id");--> statement-breakpoint
CREATE INDEX "payments_deal_idx" ON "payments" ("tenant_id","deal_id");--> statement-breakpoint
CREATE INDEX "payments_pipeline_paid_idx" ON "payments" ("tenant_id","pipeline_id","paid_on");--> statement-breakpoint
CREATE INDEX "payments_paid_on_idx" ON "payments" ("tenant_id","paid_on","created_at");--> statement-breakpoint
CREATE INDEX "payments_recorded_by_idx" ON "payments" ("tenant_id","recorded_by");--> statement-breakpoint
CREATE INDEX "payments_rule_idx" ON "payments" ("rule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_rule_deal_cycle_key" ON "payments" ("rule_id","deal_id","cycle_no") WHERE "voided_at" is null and "rule_id" is not null;--> statement-breakpoint
ALTER TABLE "payment_rules" ADD CONSTRAINT "payment_rules_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_rules" ADD CONSTRAINT "payment_rules_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "payment_rules" ADD CONSTRAINT "payment_rules_archived_by_users_id_fkey" FOREIGN KEY ("archived_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "payment_rules" ADD CONSTRAINT "payment_rules_pipeline_fk" FOREIGN KEY ("tenant_id","pipeline_id") REFERENCES "crm_pipelines"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_users_id_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_voided_by_users_id_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_deal_fk" FOREIGN KEY ("tenant_id","deal_id") REFERENCES "crm_deals"("tenant_id","id") ON DELETE SET NULL ("deal_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_pipeline_fk" FOREIGN KEY ("tenant_id","pipeline_id") REFERENCES "crm_pipelines"("tenant_id","id") ON DELETE SET NULL ("pipeline_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "clients"("tenant_id","id") ON DELETE SET NULL ("client_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "companies"("tenant_id","id") ON DELETE SET NULL ("company_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_rule_fk" FOREIGN KEY ("tenant_id","rule_id") REFERENCES "payment_rules"("tenant_id","id") ON DELETE SET NULL ("rule_id");--> statement-breakpoint
ALTER TABLE "crm_deal_logs" DROP CONSTRAINT "crm_deal_logs_action", ADD CONSTRAINT "crm_deal_logs_action" CHECK (action IN ('created', 'stage_changed', 'moved', 'added_to_pipeline', 'copied_from', 'owner_changed', 'remarks_updated', 'client_edited', 'company_edited', 'followup_scheduled', 'followup_rescheduled', 'followup_edited', 'followup_reassigned', 'followup_completed', 'followup_failed', 'followup_failed_reason', 'followup_cancelled', 'followup_reopened', 'followup_deleted', 'followup_moved_away', 'followup_moved_here', 'followup_cancel_requested', 'followup_cancel_declined', 'followup_cancel_withdrawn', 'followup_approved', 'payment_recorded', 'payment_voided'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_rules" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("payment_rules"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("payment_rules"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payments" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("payments"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("payments"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] The tenant role reads and writes rules and payments, but never
-- deletes them: a rule is archived, a payment voided (docs/payments-plan.md P7).
GRANT SELECT, INSERT, UPDATE ON "payment_rules" TO "infynix_tenant";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "payments" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] A payment is never edited. It can be voided once, and its
-- links (deal, pipeline, client, company, rule, people) only cleared, when
-- what they point at is deleted.
CREATE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.subject_name, NEW.cycle_no, NEW.title, NEW.amount, NEW.method,
      NEW.reference, NEW.paid_on, NEW.remarks, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.subject_name, OLD.cycle_no, OLD.title, OLD.amount, OLD.method,
      OLD.reference, OLD.paid_on, OLD.remarks, OLD.created_at) THEN
    RAISE EXCEPTION 'payments are not edited, only voided' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL AND (NEW.voided_at, NEW.void_reason) IS DISTINCT FROM (OLD.voided_at, OLD.void_reason) THEN
    RAISE EXCEPTION 'payment already voided' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.deal_id IS DISTINCT FROM OLD.deal_id AND NEW.deal_id IS NOT NULL)
     OR (NEW.pipeline_id IS DISTINCT FROM OLD.pipeline_id AND NEW.pipeline_id IS NOT NULL)
     OR (NEW.client_id IS DISTINCT FROM OLD.client_id AND NEW.client_id IS NOT NULL)
     OR (NEW.company_id IS DISTINCT FROM OLD.company_id AND NEW.company_id IS NOT NULL)
     OR (NEW.rule_id IS DISTINCT FROM OLD.rule_id AND NEW.rule_id IS NOT NULL)
     OR (NEW.recorded_by IS DISTINCT FROM OLD.recorded_by AND NEW.recorded_by IS NOT NULL)
     OR (OLD.voided_at IS NOT NULL AND NEW.voided_by IS DISTINCT FROM OLD.voided_by AND NEW.voided_by IS NOT NULL) THEN
    RAISE EXCEPTION 'a payment''s links can only be cleared' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER payments_guard BEFORE UPDATE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION payments_guard();--> statement-breakpoint
-- [hand-written] The deal's history records payments and voids, in the same statement.
CREATE FUNCTION payments_log() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_details jsonb;
BEGIN
  IF NEW.deal_id IS NULL THEN RETURN NULL; END IF;
  v_details := jsonb_build_object(
    'paymentId', NEW.id, 'title', NEW.title, 'amount', NEW.amount::text, 'method', NEW.method,
    'cycleNo', NEW.cycle_no, 'cycleCount', (SELECT cycle_count FROM payment_rules WHERE id = NEW.rule_id),
    'reference', NEW.reference, 'paidOn', NEW.paid_on);
  IF TG_OP = 'INSERT' THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'payment_recorded', v_details, false);
  ELSIF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
    PERFORM crm_deal_log_write(NEW.tenant_id, NEW.deal_id, 'payment_voided',
      v_details || jsonb_build_object('reason', NEW.void_reason), false);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER payments_log AFTER INSERT OR UPDATE OF voided_at ON "payments"
  FOR EACH ROW EXECUTE FUNCTION payments_log();--> statement-breakpoint
-- [hand-written] A deal moved to another pipeline joins it now (a rule anchored
-- on the deal counts from here).
CREATE FUNCTION crm_deals_pipeline_joined() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.pipeline_joined_at := now();
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER crm_deals_pipeline_joined BEFORE UPDATE OF pipeline_id ON "crm_deals"
  FOR EACH ROW WHEN (OLD.pipeline_id IS DISTINCT FROM NEW.pipeline_id)
  EXECUTE FUNCTION crm_deals_pipeline_joined();--> statement-breakpoint
-- [hand-written] New actions: payment rules under Pipeline, recording and
-- voiding under Payments.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('crm.payment_rules', 'Payment actions (set rules)', 'action', 'crm', 207),
  ('payments.record', 'Record payments', 'action', 'payments', 400),
  ('payments.void', 'Void payments', 'action', 'payments', 401)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- [hand-written] Existing companies get the defaults (DEFAULT_ROLE_ACTIONS):
-- Manager all three, Staff Record payments.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT t."id", r."role"::member_role, ai."id"
FROM "tenants" t
CROSS JOIN (VALUES ('manager'), ('staff')) AS r("role")
JOIN "access_items" ai
  ON (r."role" = 'manager' AND ai."key" IN ('crm.payment_rules', 'payments.record', 'payments.void'))
  OR (r."role" = 'staff' AND ai."key" = 'payments.record')
ON CONFLICT DO NOTHING;
