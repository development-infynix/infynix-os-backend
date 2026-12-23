CREATE TABLE "organisation_settings" (
	"tenant_id" uuid PRIMARY KEY,
	"gstin" text,
	"slug" text,
	"address" text,
	"pin_code" text,
	"state_code" text DEFAULT '32' NOT NULL,
	"logo_key" text,
	"logo_name" text,
	"logo_size" integer,
	"logo_content_type" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organisation_settings_slug_lower" CHECK ("slug" IS NULL OR "slug" = lower("slug")),
	CONSTRAINT "organisation_settings_state_code" CHECK ("state_code" ~ '^[0-9]{2}$'),
	CONSTRAINT "organisation_settings_logo_shape" CHECK (("logo_key" IS NULL) = ("logo_name" IS NULL)
          AND ("logo_key" IS NULL) = ("logo_size" IS NULL)
          AND ("logo_key" IS NULL) = ("logo_content_type" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "organisation_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_settings_slug_key" ON "organisation_settings" ("slug");--> statement-breakpoint
ALTER TABLE "organisation_settings" ADD CONSTRAINT "organisation_settings_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "organisation_settings" ADD CONSTRAINT "organisation_settings_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organisation_settings" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("organisation_settings"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("organisation_settings"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "organisation_settings" TO "infynix_tenant";
