CREATE TABLE "report_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid,
	"details" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_logs_action_valid" CHECK ("action" IN ('submitted', 'edited', 'remarked', 'remarks_cleared'))
);
--> statement-breakpoint
ALTER TABLE "report_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "report_logs_report_created_idx" ON "report_logs" ("report_id","created_at");--> statement-breakpoint
ALTER TABLE "report_logs" ADD CONSTRAINT "report_logs_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "report_logs" ADD CONSTRAINT "report_logs_report_id_reports_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "report_logs" ADD CONSTRAINT "report_logs_actor_id_users_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "report_logs" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("report_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("report_logs"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
GRANT SELECT, INSERT ON "report_logs" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] History for reports filed before logs were kept: when they were
-- submitted, their last edit (who and what changed weren't recorded) and their current
-- remarks (who wrote them wasn't recorded, so no actor).
INSERT INTO "report_logs" ("tenant_id", "report_id", "action", "actor_id", "details", "created_at")
SELECT r."tenant_id", r."id", 'submitted', r."created_by", '{}'::jsonb, r."submitted_at" FROM "reports" r
UNION ALL
SELECT r."tenant_id", r."id", 'edited', NULL, '{}'::jsonb, r."edited_at" FROM "reports" r WHERE r."edited_at" IS NOT NULL
UNION ALL
SELECT r."tenant_id", r."id", 'remarked', NULL, jsonb_build_object('remarks', r."remarks"), r."updated_at" FROM "reports" r WHERE r."remarks" IS NOT NULL;
