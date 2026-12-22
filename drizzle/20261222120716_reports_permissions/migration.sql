-- [hand-written] Reports › Post reports, View staff reports and Reports settings
-- (docs/role-permissions.md). View staff reports is offered to Manager only.
-- Reports settings starts off for both roles: only the Owner changed them before.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('reports.post', 'Post reports', 'action', 'reports', 401),
  ('reports.view_staff', 'View staff reports', 'action', 'reports', 402),
  ('reports.settings', 'Reports settings', 'action', 'reports', 403)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- Keep today's powers for roles that have Reports: everyone posted; managers
-- saw everyone's. Mirrors DEFAULT_ROLE_ACTIONS.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT ra."tenant_id", ra."role", ai."id"
FROM "role_access" ra
JOIN "access_items" menu ON menu."id" = ra."access_item_id" AND menu."key" = 'reports'
JOIN "access_items" ai
  ON ai."key" = 'reports.post'
  OR (ai."key" = 'reports.view_staff' AND ra."role" = 'manager')
ON CONFLICT DO NOTHING;
