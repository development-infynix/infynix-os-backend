-- [hand-written] reports.view_staff now also lets the role add remarks to staff
-- members' reports (docs/role-permissions.md).
UPDATE "access_items" SET "label" = 'View and review staff reports', "updated_at" = now() WHERE "key" = 'reports.view_staff';
