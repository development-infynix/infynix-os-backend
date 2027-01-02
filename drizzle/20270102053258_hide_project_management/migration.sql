-- [hand-written] Project Management was never built and isn't needed now.
-- Hidden, not deleted: an inactive item leaves the session keys and
-- Admin › Users › Roles. Set is_active back to true to restore it.
UPDATE "access_items" SET "is_active" = false, "updated_at" = now() WHERE "key" = 'project-management';
