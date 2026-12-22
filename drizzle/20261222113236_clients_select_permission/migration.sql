-- [hand-written] Clients › Select actions: selecting clients and what you do
-- with a selection (Move to CRM, bulk delete), and Move to CRM from an import
-- (docs/role-permissions.md).
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('clients.select', 'Select actions', 'action', 'clients', 103)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- Everyone with Clients could select before, so roles that have Clients keep it.
-- Mirrors DEFAULT_ROLE_ACTIONS.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT ra."tenant_id", ra."role", ai."id"
FROM "role_access" ra
JOIN "access_items" menu ON menu."id" = ra."access_item_id" AND menu."key" = 'clients'
CROSS JOIN "access_items" ai
WHERE ai."key" = 'clients.select'
ON CONFLICT DO NOTHING;
