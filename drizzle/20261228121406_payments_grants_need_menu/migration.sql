-- [hand-written] The payments backfill gave Record/Void payments and Payment
-- actions to every Manager and Staff role, but an action needs its menu
-- (Admin › Users › Roles). Drop the ones whose role lacks the parent menu.
DELETE FROM "role_access" ra
 USING "access_items" ai
 WHERE ai."id" = ra."access_item_id"
   AND ai."key" IN ('payments.record', 'payments.void', 'crm.payment_rules')
   AND NOT EXISTS (
     SELECT 1 FROM "role_access" pa
       JOIN "access_items" pi ON pi."id" = pa."access_item_id"
      WHERE pa."tenant_id" = ra."tenant_id" AND pa."role" = ra."role" AND pi."key" = ai."parent_key");
