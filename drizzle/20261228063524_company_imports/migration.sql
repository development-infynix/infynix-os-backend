CREATE TABLE "company_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"file_name" text NOT NULL,
	"row_count" integer NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"rows" jsonb DEFAULT '[]' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_imports_row_count_max" CHECK ("row_count" <= 500),
	CONSTRAINT "company_imports_name_not_blank" CHECK (length(btrim("name")) > 0),
	CONSTRAINT "company_imports_file_name_not_blank" CHECK (length(btrim("file_name")) > 0)
);
--> statement-breakpoint
ALTER TABLE "company_imports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "import_id" uuid;--> statement-breakpoint
CREATE INDEX "companies_import_id_idx" ON "companies" ("import_id");--> statement-breakpoint
CREATE INDEX "company_imports_tenant_id_idx" ON "company_imports" ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "company_imports_tenant_id_id_key" ON "company_imports" ("tenant_id","id");--> statement-breakpoint
-- Hand-edited: SET NULL ("import_id") clears only the import, never tenant_id
-- (as clients_import_fk).
ALTER TABLE "companies" ADD CONSTRAINT "companies_import_fk" FOREIGN KEY ("tenant_id","import_id") REFERENCES "company_imports"("tenant_id","id") ON DELETE SET NULL ("import_id");--> statement-breakpoint
ALTER TABLE "company_imports" ADD CONSTRAINT "company_imports_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "company_imports" ADD CONSTRAINT "company_imports_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "company_imports" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("company_imports"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("company_imports"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] The tenant role works on company imports like client imports.
GRANT SELECT, INSERT, UPDATE, DELETE ON "company_imports" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] Import companies: a new action under the Companies menu.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('companies.import', 'Import companies', 'action', 'companies', 153)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- [hand-written] Existing companies: Manager and Staff get it, like clients.import (DEFAULT_ROLE_ACTIONS).
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT t."id", r."role"::member_role, ai."id"
FROM "tenants" t
CROSS JOIN (VALUES ('manager'), ('staff')) AS r("role")
JOIN "access_items" ai ON ai."key" = 'companies.import'
ON CONFLICT DO NOTHING;
