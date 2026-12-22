-- [hand-written] CRM › Add/import deals: the board's Add deal menu (Form,
-- Existing import, Import data), POST /crm/deals and POST /crm/deals/bulk,
-- which Clients' CRM / Move to CRM use too (docs/role-permissions.md).
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('crm.add', 'Add/import deals', 'action', 'crm', 200)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- Everyone with the CRM could add deals before, so roles that have CRM keep it.
-- Mirrors DEFAULT_ROLE_ACTIONS.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT ra."tenant_id", ra."role", ai."id"
FROM "role_access" ra
JOIN "access_items" menu ON menu."id" = ra."access_item_id" AND menu."key" = 'crm'
CROSS JOIN "access_items" ai
WHERE ai."key" = 'crm.add'
ON CONFLICT DO NOTHING;
