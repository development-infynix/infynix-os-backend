-- [hand-written] clients.delete now also covers editing: editing a client
-- (PATCH /clients/:id) and renaming an import (docs/role-permissions.md).
UPDATE "access_items" SET "label" = 'Delete/edit clients and imports', "updated_at" = now() WHERE "key" = 'clients.delete';
