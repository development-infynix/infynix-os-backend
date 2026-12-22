-- [hand-written] clients.import now covers the whole Imports area: the
-- Imports tab and reading imports as well as importing (docs/role-permissions.md).
UPDATE "access_items" SET "label" = 'Imports', "updated_at" = now() WHERE "key" = 'clients.import';
