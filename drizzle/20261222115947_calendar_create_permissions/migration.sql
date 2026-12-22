-- [hand-written] Calendar › Create tasks / Create meetings / Post announcements
-- (docs/role-permissions.md). Who can create each type, set per role.
INSERT INTO "access_items" ("key", "label", "kind", "parent_key", "sort_order") VALUES
  ('calendar.task', 'Create tasks', 'action', 'calendar', 301),
  ('calendar.meeting', 'Create meetings', 'action', 'calendar', 302),
  ('calendar.announcement', 'Post announcements', 'action', 'calendar', 303)
ON CONFLICT ("key") DO UPDATE SET
  "label" = excluded."label",
  "kind" = excluded."kind",
  "parent_key" = excluded."parent_key",
  "sort_order" = excluded."sort_order",
  "is_active" = true,
  "updated_at" = now();--> statement-breakpoint
-- Keep today's powers for roles that have Calendar: everyone created tasks and
-- meetings; only managers posted announcements (C1). Mirrors DEFAULT_ROLE_ACTIONS.
INSERT INTO "role_access" ("tenant_id", "role", "access_item_id")
SELECT ra."tenant_id", ra."role", ai."id"
FROM "role_access" ra
JOIN "access_items" menu ON menu."id" = ra."access_item_id" AND menu."key" = 'calendar'
JOIN "access_items" ai
  ON ai."key" IN ('calendar.task', 'calendar.meeting')
  OR (ai."key" = 'calendar.announcement' AND ra."role" = 'manager')
ON CONFLICT DO NOTHING;
