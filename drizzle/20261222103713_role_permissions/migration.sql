CREATE TABLE "role_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"access_item_id" uuid NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_access_not_owner" CHECK ("role" <> 'owner')
);
--> statement-breakpoint
ALTER TABLE "role_access" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_items" ADD COLUMN "parent_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "role_access_tenant_role_item_key" ON "role_access" ("tenant_id","role","access_item_id");--> statement-breakpoint
ALTER TABLE "role_access" ADD CONSTRAINT "role_access_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_access" ADD CONSTRAINT "role_access_access_item_id_access_items_id_fkey" FOREIGN KEY ("access_item_id") REFERENCES "access_items"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "role_access" ADD CONSTRAINT "role_access_granted_by_users_id_fkey" FOREIGN KEY ("granted_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "role_access" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("role_access"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("role_access"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] Company-scoped work runs through TenantDb (role infynix_tenant):
-- it reads and writes its own company's role permissions.
GRANT SELECT, INSERT, UPDATE, DELETE ON "role_access" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] The actions inside menus (docs/role-permissions.md, section 3).
-- sort_order keeps each menu's actions together, after every menu.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('crm.actions', 'See the Actions tab', 'action', 'crm', 201),
  ('crm.pipelines', 'Manage pipelines', 'action', 'crm', 202),
  ('crm.stages', 'Manage stages', 'action', 'crm', 203),
  ('crm.assign', 'Assign deals', 'action', 'crm', 204),
  ('crm.transfer', 'Move and add deals to other pipelines', 'action', 'crm', 205),
  ('crm.delete', 'Delete deals', 'action', 'crm', 206),
  ('clients.import', 'Import clients', 'action', 'clients', 101),
  ('clients.delete', 'Delete clients and imports', 'action', 'clients', 102)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- [hand-written] Release day (decision R3): in every company, Manager and Staff
-- get every active menu, plus today's actions. Mirrors seedRoleDefaults /
-- DEFAULT_ROLE_ACTIONS in src/access/permissions.ts. user_access is no longer
-- read and is dropped in a later release.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT t."id", r."role"::member_role, ai."id"
FROM "tenants" t
CROSS JOIN (VALUES ('manager'), ('staff')) AS r("role")
JOIN "access_items" ai ON ai."is_active"
WHERE ai."kind" = 'menu'
   OR (r."role" = 'manager' AND ai."key" IN ('crm.actions', 'crm.pipelines', 'crm.stages', 'crm.assign', 'crm.transfer', 'crm.delete', 'clients.import', 'clients.delete'))
   OR (r."role" = 'staff' AND ai."key" IN ('crm.delete', 'clients.import', 'clients.delete'))
ON CONFLICT DO NOTHING;
