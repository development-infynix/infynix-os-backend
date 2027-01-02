CREATE TABLE "organisation_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"file_key" text NOT NULL,
	"file_name" text NOT NULL,
	"file_size" integer NOT NULL,
	"content_type" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "organisation_images_kind" CHECK ("kind" IN ('seal', 'signature')),
	CONSTRAINT "organisation_images_title_length" CHECK (char_length("title") BETWEEN 1 AND 80),
	CONSTRAINT "organisation_images_file_size" CHECK ("file_size" > 0)
);
--> statement-breakpoint
ALTER TABLE "organisation_images" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_images_tenant_id_id_key" ON "organisation_images" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_images_title_key" ON "organisation_images" ("tenant_id","kind",lower("title")) WHERE "archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX "organisation_images_tenant_kind_idx" ON "organisation_images" ("tenant_id","kind","created_at");--> statement-breakpoint
ALTER TABLE "organisation_images" ADD CONSTRAINT "organisation_images_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "organisation_images" ADD CONSTRAINT "organisation_images_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "organisation_images" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("organisation_images"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("organisation_images"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] The app reads, adds, renames and archives; no DELETE, so a
-- seal or signature a document printed can never disappear (organisation-module.md §4a).
GRANT SELECT, INSERT, UPDATE ON "organisation_images" TO "infynix_tenant";
