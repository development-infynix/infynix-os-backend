-- [hand-written] The "Payments & Budget" menu is now "Payments", key included
-- (nothing was built on it yet). Grants point at the item's id, so every
-- role's and person's access carries over unchanged.
UPDATE "access_items"
   SET "key" = 'payments', "label" = 'Payments', "updated_at" = now()
 WHERE "key" = 'payments-budget';
