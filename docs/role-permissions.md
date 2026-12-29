# Role permissions

What each role may open and do, set once per role instead of per person. Phase 2 item 1 of the CRM ([pipeline-module.md › Permissions](pipeline-module.md#part-4-permissions)).

- **Status:** built 22 Dec 2026 (backend, frontend, unit tests). Migration `drizzle/20261222103713_role_permissions` applied.
- **Replaces:** per-person menu ticks in the user drawer ([access-model.md](access-model.md)), and the fixed `use` / `manage` split inside the CRM (`CrmPolicy`).
- **Related:** [access-model.md](access-model.md), [pipeline-module.md](pipeline-module.md), [pipeline-module.md › Deal assignment](pipeline-module.md#part-2-deal-assignment), [pipeline-module.md › Deal transfer](pipeline-module.md#part-3-deal-transfer), [clients-module.md](clients-module.md), [performance.md](performance.md)

**Where it lives:** Admin › Users, which gets two tabs: **Users** (today's list) and **Roles**.

---

## 1. The model in one paragraph

There are three roles: **Owner**, **Manager** and **Staff**. The Owner holds everything and can't be edited. Manager and Staff each hold a list of **permissions**: the **menus** they can open, and the **actions** they can take inside those menus. Everyone with a role gets exactly that role's list, so changing the Staff card changes every staff member at once. Nothing is granted to one person any more. The pipeline access list in the CRM stays: a manager still needs to be on a pipeline to see it, and needs the permission to act in it.

```
access_items (global)                 role_access (per company)
─────────────────────                 ─────────────────────────
crm             menu                  tenant_id, role, access_item_id
crm.actions     action  parent crm    granted_by, granted_at
crm.assign      action  parent crm    unique (tenant_id, role, access_item_id)
crm.add         action  parent crm
clients.add     action  parent clients
clients.import  action  parent clients
clients.select  action  parent clients
calendar.task   action  parent calendar   (and calendar.meeting, calendar.announcement)
reports.post    action  parent reports    (and reports.view_staff "View and review" [Manager only], reports.settings)
…
```

---

## 2. Decisions

| # | Decision |
|---|---|
| R1 | **Fixed roles (confirmed 22 Dec):** Owner, Manager and Staff, matching `users.role`. No custom roles for now. |
| R2 | **Menus move to roles too (confirmed 22 Dec):** each role card holds both menus and actions. The per-person **Menu access** section of the user drawer goes away. |
| R3 | **Release day keeps today's powers (confirmed 22 Dec):** Manager and Staff start with exactly the actions they have now (section 4), and **every menu** (confirmed 22 Dec): the Owner then turns off what a role shouldn't open. |
| R4 | **The Owner card** is shown locked with everything on. The Owner can't be locked out. |
| R5 | **Only the Owner edits roles**, the same check as editing members today (`TenantPolicy.administer`). |
| R6 | **Actions belong to a menu.** An action can only be on while its menu is on: turning a menu off turns its actions off; turning an action on turns its menu on. |
| R7 | **The CRM's Actions tab is a permission** (`crm.actions`). Without it the tab doesn't show. Each card on it is a permission of its own (section 3), so a role can have the tab with only some cards. A card's permission also governs the same action elsewhere, for example Move to pipeline in the board's Select menu. |
| R8 | **The server checks every permission**, not only the screen: a route needs its key or answers 403. Hiding a button is never the only guard. |
| R9 | **Pipeline access lists stay.** Seeing a pipeline still needs a membership row (Owner excepted); acting in it needs the permission too. |
| R10 | **Deal visibility is unchanged:** managers and staff see only the deals they own ([pipeline-module.md › Deal visibility](pipeline-module.md#deal-visibility)). Permissions decide what they can do, not which deals they see. |
| R11 | **Changes apply on the next request.** The session's `access` list is read per request, as today, so nobody needs to sign out. |

---

## 3. The permission list

Grouped as the role card shows it. Keys are stable; labels can change.

| Key | Kind | Label | Covers today's routes |
|---|---|---|---|
| `crm` | menu | CRM | the board, search, opening deals, dragging, adding deals (form, imports, Move to CRM) |
| `crm.add` | action | Add/import deals | The whole **Add deal** button on the board, with all three options (Form, Existing import, Import data); `POST /crm/deals` and `POST /crm/deals/bulk`. The import routes those options use (`GET /client-imports/search`, `GET /clients/ids`, `POST /client-imports`, `POST /clients/import`) accept `crm.add` or `clients.import`. Clients' CRM button and Move to CRM also need it. Migration `20261222114156_crm_add_permission`. |
| `crm.actions` | action | See the Actions tab | the tab itself |
| `crm.pipelines` | action | Manage pipelines | create, rename, delete pipelines; delete impact; eligible users for the wizard |
| `crm.stages` | action | Manage stages | add, rename, reorder, delete stages |
| `crm.assign` | action | Assign deals | the Assign deals drawer: overview, rules, Share / Give / Unassign / Transfer, access users; changing a deal's owner in the deal drawer |
| `crm.transfer` | action | Move and add deals to other pipelines | `POST /deals/transfer`, `GET /pipelines/:id/deal-ids`; Deal transfer card, Select and card menus |
| `crm.delete` | action | Delete deals | `DELETE /deals/:id`, `POST /deals/delete` |
| `clients` | menu | Clients | list, view, add and edit clients |
| `clients.add` | action | Add clients | `POST /clients` (the Add client form). Added 22 Dec 2026, migration `20261222112555_clients_add_permission`. |
| `clients.import` | action | Imports | The whole Imports area: the Imports tab, every `/client-imports` route except delete, `GET /clients/ids`, `POST /clients/import`. Without it the Clients page has no tabs (only the list), no import filter and no Select imports, and the CRM's Add deal has no Existing import or Import data. Labelled "Imports" from migration `20261222112941_clients_imports_label`. |
| `clients.select` | action | Select actions | The select circles on the Clients list and everything a selection does: the Select menu, CRM (add the selection to a pipeline) and bulk delete (`DELETE /clients`, which also needs `clients.delete`). Also Move to CRM on an import card. Migration `20261222113236_clients_select_permission`. Adding to a pipeline goes through the CRM's own route, which the CRM's Existing import also uses, so the server doesn't check this key there. |
| `calendar.task` | action | Create tasks | Creating a task (`POST /calendar` with `type: task`). Who a task may be assigned to is still by role (T4). |
| `calendar.meeting` | action | Create meetings | Creating a meeting. |
| `calendar.announcement` | action | Post announcements | Creating an announcement. Replaces C1 (owners and managers only). Defaults: Manager on, Staff off. Migration `20261222115947_calendar_create_permissions`. |
| `reports.post` | action | Post reports | Filing a new report and uploading its file (`POST /reports`, `POST /reports/files`). Fixing or deleting your own within the edit window needs only the menu. |
| `reports.view_staff` | action | View and review staff reports | Seeing **your own plus staff members'** reports, and **adding remarks to staff members' reports** (`PATCH /reports/:id/remarks`; not your own or the Owner's — before: Owner only; label from migration `20261222121854_reports_review_label`), and the person filter limited to yourself and staff. The Owner's and other managers' reports stay hidden (404). Before: managers saw everyone's; narrowed 22 Dec 2026. The Owner always sees all; without it, your own only. **Offered to Manager only** (`ONLY_FOR_ROLES` in `access/permissions.ts`): the Staff drawer doesn't list it and saving it for Staff is refused. |
| `reports.settings` | action | Reports settings | Timezone, due time and off days (`PATCH /reports/settings`). Off for both roles by default (before: Owner only). Migration `20261222120716_reports_permissions`. |
| `clients.delete` | action | Delete/edit clients and imports | `PATCH /clients/:id` (the client drawer's Edit), `DELETE /clients/:id`, `DELETE /clients` (with `clients.select`), import deletes, and renaming an import (`PATCH /client-imports/:id`, with `clients.import`). Without it the client drawer has no footer. Labelled from migration `20261222113716_clients_edit_label`. |
| `calendar`, `reports`, … | menu | (today's menus) | unchanged: the menu is the whole permission until those modules get actions |

`crm.pipelines`, `crm.stages`, `crm.assign` and `crm.transfer` are the cards on the Actions tab, so they need `crm.actions` as well as `crm` (R6). `crm.delete` lives on the board and needs only `crm`. It's the only switch for deleting deals; there's no per-pipeline toggle (crm-statuses.md §4).

This closes gap A from the 22 Dec review: Staff without `crm.assign` no longer get the pipeline-wide counts, because `GET /pipelines/:id/assignment` needs `crm.assign`.

---

## 4. Release-day defaults (R3)

Actions, matching what `CrmPolicy` and `ClientPolicy` allow today:

| Permission | Manager | Staff |
|---|---|---|
| `crm.actions`, `crm.pipelines`, `crm.stages`, `crm.assign`, `crm.transfer` | on | off |
| `crm.delete` | on | on |
| `clients.add`, `clients.import`, `clients.delete`, `clients.select` | on, if the role has `clients` | on, if the role has `clients` |

One behaviour change, on purpose: Staff lose the read-only Assign deals drawer (gap A). Everything they could change before, they still can.

**Menus:** every active menu, for both roles (R3). New companies start the same way at sign-up.

---

## 5. Data model

**`access_items`** gains:

| Column | Type | Notes |
|---|---|---|
| `parent_key` | `text null` | for an action, the menu it belongs to (`crm`, `clients`); null for menus |

Seeded with the action rows in section 3 (`kind = 'action'`, which the enum already has).

**`role_access`** (new, company-owned, RLS like `user_access`):

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` | primary key |
| `tenant_id` | `uuid` | FK `tenants.id`, `ON DELETE CASCADE` |
| `role` | `member_role` | `manager` or `staff` only (check); the Owner is never stored |
| `access_item_id` | `uuid` | FK `access_items.id`, `ON DELETE CASCADE` |
| `granted_by` | `uuid null` | FK `users.id`, `ON DELETE SET NULL` |
| `granted_at` | `timestamptz` | default `now()` |

Unique `(tenant_id, role, access_item_id)`.

**`user_access`** stops being read on release day and is dropped one release later, once nothing points at it.

**Migration:** creates `role_access`, seeds the action items, and backfills every company's two roles: every active menu, and the actions from section 4. Sign-up gives a new company the same defaults (`DEFAULT_ROLE_KEYS` in code, mirrored in the migration).

---

## 6. Engine

- **Session keys** (`AccessService.keysFor`): the Owner gets every active key; anyone else gets the keys held by their **role** in their company. One query, joined to active items, as today.
- **Checks:** one generic policy, `@Can(AccessPolicy, 'crm.assign')`, replaces the per-module `use` / `manage` methods. `CrmPolicy.use` becomes the `crm` key; `manage` splits into the action keys of section 3.
- **Saving a role:** the whole list in one statement (delete what was removed, insert what was added), with R6 enforced on the server: an action without its menu is refused with 400.
- **Round trips:** reading keys stays one query per request; saving a role is one statement ([performance.md](performance.md)).

---

## 7. API

| Method | Path | Who | Body → response |
|---|---|---|---|
| `GET` | `/api/v1/roles` | Owner | → `{ roles: [{ role, keys, memberCount, locked }], items: AccessItem[] }`. Roles are owner (every key, `locked: true`), manager and staff; `items` is the active catalogue in `sort_order`, each with `parentKey`. |
| `PUT` | `/api/v1/roles/:role` | Owner | `{ keys: string[] }` → the same shape as `GET`. `role` is `manager` or `staff`; `owner` is 400. 400 also for an unknown key, an action without its menu, or an Actions-tab card without `crm.actions` (`ACTION_NEEDS` in `access/permissions.ts`). |

`GET /access/items`, `GET /members/:id/access` and `PUT /members/:id/access` are removed. The `user_access` table is no longer read; it is dropped in a later release.

---

## 8. Frontend

- **Admin › Users** gets the app's segmented tabs: **Users** and **Roles**. The tab is remembered, like the Clients tabs.
- **Roles tab:** three `card-3d` cards, **Owner**, **Manager** and **Staff**, each with its member count and a short line ("Everything, can't be changed" / "N of M permissions").
- **Clicking a card** opens the drawer for that role: one section per menu, with the menu's own toggle at the top and its actions beneath it, indented. Actions are disabled while their menu is off (R6). Turning a menu on ticks all its actions, which the owner can then untick one by one; turning a menu off turns its actions off; turning a card on turns on See the Actions tab, and turning that off turns the cards off. **Reset** and **Save** sit in a footer pinned to the bottom. The Owner's drawer is read-only.
- **User drawer:** Details and Permissions tabs in the header (no name there). Permissions is a read-only summary, deliberately not a checklist so it can't be mistaken for the role drawer: a dashed note "Set by the ‹Role› role" with **Open role**; **Can open** lists each menu they have with their allowed actions as green tags ("View and work only" when none); **No access** lists the other menus in one muted line.
- **CRM:** the Actions tab shows only with `crm.actions`; each card only with its key; Move / Add in the Select and card menus only with `crm.transfer`; Delete only with `crm.delete`. The Add deal button shows only with `crm.add`, and then with all three options (gated at the button, not per option). Clients: Add client › Form and the empty-state drawing need `clients.add`; Add client › Imports, the empty-state import and Rename on import cards need `clients.import`; row, bulk, drawer and import-card Delete need `clients.delete`. A card's settings button hides when it has nothing in it. Add client is a menu only with both Add and Import; with one it opens that directly; with neither it's hidden.

---

## 9. Tests

- **e2e:** keys per role; changing the Staff role changes a staff member's next request; an action without its menu is refused; every CRM and Clients route answers 403 without its key; the backfill gives each role today's actions; Staff get 403 from `GET /pipelines/:id/assignment`.
- **Unit:** the policy maps keys to routes; the Owner always passes.

---

## 10. Acceptance criteria

- [ ] Admin › Users has Users and Roles tabs.
- [ ] The Roles tab shows Owner (locked), Manager and Staff cards with member counts.
- [ ] Turning a permission off for Staff hides it for every staff member on their next page load, and the API refuses it.
- [ ] Turning a menu off turns its actions off; an action can't be turned on without its menu.
- [ ] Staff without Assign deals don't see the Assign deals card, and the API answers 403.
- [ ] On release day, managers and staff can do exactly what they could before, apart from Staff losing the read-only Assign deals drawer.
- [ ] The user drawer no longer has menu ticks and points to the role.

---

## 11. Open questions

| # | Question | Recommendation |
|---|---|---|
| Q1 | ~~Release-day menus~~ | **Decided 22 Dec:** every menu for both roles (R3). |
| Q2 | **Per-person exceptions later** (one staff member who may import). Not in this version: the answer today is to make them a manager. | Leave out; revisit only if asked. |
