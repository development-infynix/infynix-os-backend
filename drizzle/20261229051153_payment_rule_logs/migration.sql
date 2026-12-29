CREATE TABLE "payment_rule_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"rule_id" uuid,
	"action" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"details" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_rule_logs_action" CHECK (action IN ('created', 'edited', 'replaced', 'removed'))
);
--> statement-breakpoint
ALTER TABLE "payment_rule_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "payment_rule_logs_pipeline_created_idx" ON "payment_rule_logs" ("pipeline_id","created_at","id");--> statement-breakpoint
ALTER TABLE "payment_rule_logs" ADD CONSTRAINT "payment_rule_logs_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "payment_rule_logs" ADD CONSTRAINT "payment_rule_logs_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "payment_rule_logs" ADD CONSTRAINT "payment_rule_logs_pipeline_fk" FOREIGN KEY ("tenant_id","pipeline_id") REFERENCES "crm_pipelines"("tenant_id","id") ON DELETE CASCADE;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_rule_logs" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("payment_rule_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("payment_rule_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] Append-only for the app: no UPDATE or DELETE.
GRANT SELECT, INSERT ON "payment_rule_logs" TO "infynix_tenant";
