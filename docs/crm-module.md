# CRM module

Everything the CRM does and how it's built: pipelines, stages and the board; who owns each deal; moving deals between pipelines; permissions; each deal's history and remarks; follow-ups shared with the Calendar; and companies (B2B). What's still to do is in **[crm-todo.md](crm-todo.md)**.

This file joins six earlier docs (crm-phase1, user-deals-assignment, deal-transfer, the permissions part of crm-phase2-plan, crm-history-plan, followup-plan). Section numbers such as "§2" or decision ids such as "F4" and "H12" refer to the part they're in.

| Part | What | Built |
|---|---|---|
| [1. Core](#part-1-core) | Pipelines, stages, the board, deals, the deal drawer | 23 Nov 2026 |
| [2. Deal assignment](#part-2-deal-assignment) | Rules for new deals, bulk tools, access users, deal visibility | 20–21 Nov 2026 |
| [3. Deal transfer](#part-3-deal-transfer) | Move and Add deals to another pipeline | 21 Nov 2026 |
| [4. Permissions](#part-4-permissions) | Role permissions in the CRM (design in role-permissions.md) | 22 Dec 2026 |
| [5. Deal history and remarks](#part-5-deal-history-and-remarks) | The History tab and Remarks | 23 Dec 2026 |
| [6. Follow-ups](#part-6-follow-ups) | Follow-ups on deals, on the Calendar and in the deal drawer | 23 Dec 2026 |
| [7. Companies and opportunities](#part-7-companies-and-opportunities) | B2B: a Companies directory and Companies pipelines | 28 Dec 2026 |

---

## Part 1: Core

Port of the CRM from our earlier single-tenant ERP to Infynix OS (multi-tenant): pipelines, stages, the board and deals.

- **Status:** built 23 Nov 2026 (phase 1: core, assignment, transfer). Permissions and the activity log followed in Dec 2026 (Parts 4–5); payments and qualification are in [crm-todo.md](crm-todo.md).
- **Reference backend:** https://github.com/explorewings/erp-backend/tree/main/src/crm (schema: `src/schema/crm.ts`)
- **Reference frontend:** https://github.com/explorewings/erp-frontend/tree/main/src/crm
- **Related docs:** [clients-module.md](clients-module.md) (clients, imports and the no-duplicates rule), [performance.md](performance.md) (round-trip rules every CRM query follows), [role-permissions.md](role-permissions.md), [calendar-module.md](calendar-module.md)

The data model and behaviour carry over. Tenancy, access checks, the user and client models, and the frontend stack change, so this is a port, not a copy.

---

### What the reference does

#### Data

| Table | Purpose |
|---|---|
| `crm_pipelines` | Name, sort position, creator, deal assignment rule (`creator`, `manual`, `single_user`, `round_robin`), round-robin cursor, single-user target. |
| `crm_pipeline_stages` | Ordered stages per pipeline; names unique per pipeline (case-insensitive). |
| `crm_pipeline_users` | Access list: which users can work in which pipeline. |
| `crm_deals` | One deal per client per pipeline, in one stage, with an optional owner. The owner must be on the pipeline's access list (composite foreign key). Records how the owner was assigned. |
| `crm_pipeline_activity` | History of rule changes, assignments, unassignments and access changes; the actor's name is copied in so it survives renames and deletes. |

#### Features

- **Kanban board:** drag deals between stages, cards loaded in pages per column, search by client name, email or phone.
- **Pipelines:** a wizard (name, stages, the users allowed in); deleting one after a confirmation showing what will be removed. Clients are never touched.
- **Stages:** add, rename, reorder, delete.
- **Deals:** add one by creating a new client (client and deal saved together), or bulk-add existing clients, skipping clients already in the pipeline.
- **Assignment:** rules per pipeline (round robin locks the pipeline row so concurrent deals don't get the same owner); bulk distribute and unassign with a history panel.
- **Transfer:** move or copy deals to another pipeline. Owners are cleared, then reassigned only if the target pipeline uses `round_robin` or `single_user`. Clients that already have a deal in the target are skipped and reported.

---

### Role mapping

| Reference | Infynix OS | In Infynix OS today |
|---|---|---|
| superadmin / superuser | **owner** | Sees every pipeline and every deal; never on an access list; never owns deals. Manages everything. |
| admin | **manager** | Manages pipelines, stages, access lists and deal assignment in pipelines they're on (the CRM `manage` check, until System settings gives per-role rights). Is put on the access list of any pipeline they create. Sees only the deals they own. |
| staff | **staff** | Works inside pipelines they're on, on the deals they own; sees the Assign deals drawer read-only. |

The Owner sees every deal. Managers and staff see only the deals they own, in pipelines they're on: unassigned deals and other people's deals are hidden (changed 2026-11-26, see [Deal visibility](#deal-visibility)). Pipelines and deals a person can't see return "not found", so their existence isn't revealed.

---

### Adapting to multi-tenancy (done)

1. **Tenant scoping:** every CRM table has `tenant_id`, row-level security with the `tenant_isolation` policy, and is reached through `TenantDb.run`. Cross-table links use per-company composite foreign keys, so a deal can't point at another company's stage, client or owner.
2. **IDs:** `uuid` everywhere.
3. **Access:** the reference's `menu:crm` and `MenuAccessGuard` became our access key `crm` with `@Can(CrmPolicy, 'use' | 'manage')`.
4. **Users:** `username` became `fullName`; `status = 'inactive'` became `isActive = false`.
5. **Clients:**
   - Validation uses our `normalizeContact` and `assertContact`.
   - One person, one client per company (same email or phone): the CRM's Add deal form reuses an existing client instead of copying it. See [clients-module.md](clients-module.md).
6. **Deletes:** deals go with their client (`ON DELETE CASCADE`); deleting an import deletes its clients and therefore their deals.
7. **Module wiring:** our auth and tenancy guards, with no separate `JwtModule`.

---

### Frontend

| Reference | Infynix OS |
|---|---|
| JavaScript (`.jsx`) | TypeScript |
| react-router | TanStack Router (`/_authed/crm` with `requireAccess('crm')`) |
| Hand-written fetch hooks | TanStack Query |
| Tailwind v3 | Tailwind v4 with `tokens.css` and the cream theme in `frontend/DESIGN.md` (handled cards use the `card-3d` raised surface) |
| react-icons | lucide (plus `@animateicons/react` for the animated unassign icon) |
| `@dnd-kit` | `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` |

The structure follows the reference: pipeline selector, board, deal details drawer, create-pipeline wizard, manage pipelines and manage stages drawers, Assign deals drawer (Access users and Deal assign tabs), search modal. The transfer drawer is built; deal history is in Part 5.

---

### What phase 1 built

#### Part 1: Core (built)

Built:
- [x] Schema and migrations for pipelines, stages, access list and deals, with RLS.
- [x] Pipelines: list, create with the wizard (the creator goes on the access list unless they're the Owner), rename, delete with the impact count. A default "Sales" pipeline is created the first time a company opens the CRM.
- [x] Stages: add, rename, reorder, delete (only empty stages can be deleted).
- [x] Access list: set in the wizard, edited in Assign deals › Access users.
- [x] **Board:**
  - 100 cards per column, then 100 more as you scroll (infinite scroll), with the stage's true total in the header
  - drag to move or reorder with an optimistic save; moves in one pipeline queue under a row lock so two quick moves can't undo each other
  - search in its own modal (server-side, debounced, this pipeline only)
  - **Select mode:** tick cards, then the Select button's menu offers **Move to pipeline**, **Add to pipeline** (Owner and managers) and **Delete** (with a confirmation; `POST /crm/deals/delete`, 500 per request, only deals in pipelines you can see)
  - **Card options** (the settings icon on each card): a floating menu with **Add to pipeline**, **Move to pipeline** (Owner and managers) and **Delete** (`DELETE /crm/deals/:id`, with a confirmation)
- [x] **Deals:**
  - created from the Add deal menu:
    - **Form:** one new client, or the existing client with that email or phone
    - **Existing import:** tick whole imports, choose the stage
    - **Import data:** the Excel import, then its clients go into a chosen stage
  - bulk-added from the Clients page with **Move to CRM**, either from a selection or from an import card's menu
  - all of these use one bulk-add statement: 500 clients per request, retry from a failed chunk, clients already in the pipeline skipped
  - the two import options need the `clients` grant as well as `crm`
- [x] **Deal details drawer:** the header holds only the **Details / History** tabs and close (the client's name is in the panel below). Panels in order: **Client** (name, email, phone), **Deal** (stage, pipeline, owner, added date) and **Custom details**. The Owner and managers change the owner with the app's standard dropdown (button and list, not the browser select); Escape closes the list, not the drawer. The History tab came later ([Part 5](#part-5-deal-history-and-remarks)).
- [x] **Performance:** the board, the pipeline list and every bulk action follow [performance.md](performance.md). Opening the CRM went from about 4 s to about 1 s from a developer machine.

Follow-ups, done 23 Nov:
- [x] **Delete confirmations mention deals:** deleting a client (one or a selection) or an import says their deals in every CRM pipeline go too.
- [x] **Fixes from the 23 Nov review:**
  - stage delete takes the pipeline lock before checking the stage is empty, and maps a late foreign-key clash to the friendly 409, never a 500
  - the board drops selected cards that vanished after a refresh, so Move / Add / Delete never send deals someone else moved

#### Part 2: Assignment (built 20–21 Nov 2026)

See [Part 2: Deal assignment](#part-2-deal-assignment).

- [x] The four rules for new deals (Creator by default, Manual, Round robin, Single user), applied inside the bulk-add statement with the round-robin cursor under the pipeline lock.
- [x] **Eligible owners:** active people with the `crm` grant on the pipeline's access list, never the Owner. Deactivated people keep their deals but get no new ones.
- [x] **Bulk tools, 500 deals per one-statement request with progress:**
  - **Share** (round robin) and **Give** (single user)
  - per-person **Unassign**: this card's deals, or all of theirs
  - **Revert round robin**
- [x] **Access users:** removing someone who owns deals asks **Unassign** or **Transfer to…** someone staying; removing the Single user target switches the rule to Manual.
- [x] **Owner on deals:** shown on each card (in place of the added date), and picked by hand in the deal drawer (source `manual`).
- [x] **Tests:** 9 e2e tests against the real database cover the rules, tools, handover, eligibility and the owner foreign key.
- [ ] Manual run-through of the checklist in Part 2 §8.

#### Part 3: Transfer (built 21 Nov 2026)

See [Part 3: Deal transfer](#part-3-deal-transfer).

- [x] **Move** and **Add** (copy) deals to another pipeline through one endpoint, 500 per request, with skipped clients named. Owners follow the reference: cleared, then reassigned only if the target uses Round robin or Single user.
- [x] **Three ways in**, all the same drawer:
  - the **Deal transfer** card in Actions (a menu card: Add / Move), by whole stages: **Stages · Destination**
  - the board's **Select** menu, for the ticked cards
  - a card's **options** menu, for that one deal
  The last two open straight at Destination.
- [x] A strip above the footer says what the target's assignment rule will do to owners.
- [x] **Tests:** 8 e2e tests (Move, Add, owners by rule, errors, a 500-deal chunk, and bulk delete).
- [ ] Manual run-through of Part 3 §8.

#### Phase 2

Permissions ([Part 4](#part-4-permissions)) and the activity log, as deal history ([Part 5](#part-5-deal-history-and-remarks)), were built in Dec 2026. Payment and qualification actions are still to do: [crm-todo.md](crm-todo.md).

---

### Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Manager powers | Managers manage pipelines, stages, access lists and assignment in pipelines they're on (the CRM `manage` check). Finer rights came with permissions (Part 4). |
| 2 | Staff visibility | **Changed 2026-11-26:** managers and staff see only the deals they own, inside the pipelines they're on (not unassigned deals, not other people's). The Owner sees every deal. See [Part 2: Deal assignment](#deal-visibility). |
| 3 | Client activity log | Client edits are logged on each of the client's deals (`client_edited`, Part 5). |
| 4 | IDs | `uuid`, done. |
| 5 | Duplicate clients | One client per email or phone per company (database-enforced); the same person may be a client of other companies. |
| 6 | Bulk chunk size | 500 per request for every CRM and clients bulk action; Excel import chunks are also capped at 512 KB. |

---

## Part 2: Deal assignment

Who owns each deal in a pipeline: the pipeline's **rule for new deals**, the **bulk tools** for existing deals, the **Access users** list that decides who can own deals, and the owner shown on every deal.

- **Status:** built 20–21 Nov 2026 (migration `20261120114702_wet_randall`, applied); the UI was simplified on 21 Nov to follow the reference; the manual checks in section 8 are pending
- **Code:** `src/crm/crm-assignment.{repository,service,controller}.ts`, the rule inside `CrmRepository.addExistingClients`; frontend `src/crm/components/assign/` and the owner on `KanbanCard` / `DealDetailsDrawer`
- **Tests:** `test/crm-assignment.e2e-spec.ts` (9 tests against the real database); see section 7 for what they cover
- **Reference:** the earlier ERP's `explorewings/docs/crm-deal-assignments.md` (WI-1). The behaviour carries over; the changes are listed in section 2.
- **Related:** [Part 1: Core](#part-1-core) (part 2: Assignment), [access-model.md](access-model.md), [performance.md](performance.md)
- **Backend:** NestJS · Drizzle · PostgreSQL (Neon) with row-level security through `TenantDb.run()`
- **Frontend:** React · TanStack Query · the `card-3d` surface for cards (see `frontend/DESIGN.md`)

**Where it lives:** CRM › **Actions** › **Assign deals** card › the **Assign deals** drawer, with tabs **Access users** and **Deal assign**.

---

### 1. The model in one paragraph

Each pipeline has an **access list** (`crm_pipeline_users`) of the people who can work in it. A deal can have one **owner**, who must be on that same pipeline's access list; the database enforces this with a foreign key. The pipeline's **rule** (Creator, Manual, Round robin or Single user) picks the owner of deals added from now on. The **bulk tools** (Share, Give, per-person Unassign, Revert round robin) change the owners of existing deals whenever they're used, whatever the rule. **Transfer** moves a person's deals to someone else when they're removed from the access list. Every assignment records how it happened (`assignment_source`). The company **Owner** sees and acts on every deal, so is never an owner of one; only managers and staff can be.

```
crm_pipelines ──< crm_deals >── owner_id
      │                            │
      └──< crm_pipeline_users >────┘   (tenant_id, pipeline_id, owner_id)
           (who can work here)          must be a row here
```

---

### 2. Decisions

| # | Decision |
|---|---|
| D1 | **Rule ≠ tools.** The rule only decides who owns deals added from now on (Add deal form, Existing import, Import data, Move to CRM). Changing it never touches existing owners. The tools act on existing deals at any time. |
| D2 | **Four rules:** `creator` (default for every pipeline), `manual`, `round_robin`, `single_user`. |
| D3 | **Creator:** whoever adds the deal owns it, if eligible; otherwise it stays unassigned. A deal the Owner adds stays unassigned. **Manual:** new deals stay unassigned. |
| D4 | **Round robin:** the next eligible person in a stable order (user id), from a cursor stored on the pipeline (`round_robin_cursor`), shared by the rule and the Share tool, and reset to 0 when the rule switches to round robin. |
| D5 | **Single user:** every new deal goes to the pipeline's chosen person (`single_user_id`), who must be eligible when saved (400 otherwise). If they're later not eligible, new deals stay unassigned. If they're removed from the access list, the rule switches to `manual`. Choosing another rule clears the target. |
| D6 | **Eligible owner** = in the same company (RLS and per-company keys), **active**, holds the **`crm` grant**, is on **this pipeline's access list**, and is **not the Owner**. Every rule, tool and manual pick chooses only from eligible people; the access list is the one source. |
| D6a | **The pipeline's creator is put on its access list** when they create it, unless they're the Owner, so the manager who makes a pipeline can always see it and own its deals. The pipeline records who created it (`created_by`). |
| D7 | **Deactivated users, or users who lose the `crm` grant, keep their deals.** They can't sign in (or open the CRM), so there's no "No access" badge. They stop receiving new deals because they're no longer eligible. |
| D8 | **Assignment source** (`crm_deals.assignment_source`): `round_robin`, `single_user` or `creator` when the rule or a tool assigned it, `manual` when a person picked the owner in the deal drawer. It means something only while `owner_id` is set. |
| D9 | **Unassign per person, transfer on removal.** Each person's row in the Round robin and Single user lists has an **unassign icon** (an animated rotate-back icon). It opens a small menu, as in the reference: **Unassign ‹this card's method› deals** or **Unassign all deals**, each with its count, where an option is disabled when it would remove nothing or the same deals as the other. A confirmation follows. **Removing someone from Access users** who owns deals asks **Unassign them** or **Transfer to…** (another eligible person staying on the pipeline). **Transfer only changes the owner**: it has nothing to do with the assignment rules, never changes the pipeline's rule, and each deal keeps its source. The backend also has a per-person transfer endpoint with no UI for now. |
| D10 | **Bulk tools run 500 deals per request**, each request one SQL statement under the pipeline lock, looping until nothing remains, with progress (see [performance.md](performance.md)). |
| D11 | **Who can use it:** the role's **Assign deals** permission (`crm.assign`, with `crm.actions`), set in Admin › Users › Roles ([role-permissions.md](role-permissions.md)). On release day managers have it and staff don't. Without it the card is hidden and every route, reads included, answers 403. *(Was: Owner and managers write, everyone reads; changed 22 Dec 2026.)* |
| D12 | **Owner on deals:** each deal card and the deal drawer show the owner; the drawer lets a manager or Owner pick or clear it by hand (source `manual`). |
| D13 | **Not in this version:** an assignment history log (the reference's WI-1b); a "don't assign to managers" filter. |
| D14 | **Deal visibility (2026-11-26):** managers and staff see only deals they own. See [Deal visibility](#deal-visibility). |

---

### 3. Data model

**`crm_pipelines`** gains:

| Column | Type | Notes |
|---|---|---|
| `assignment_rule` | `text not null default 'creator'` | check: one of the four rules |
| `single_user_id` | `uuid null` | the Single user target; foreign key below |
| `round_robin_cursor` | `integer not null default 0` | check `>= 0` |
| `created_by` | `uuid null` | who created it (users, `ON DELETE SET NULL`); null for pipelines made before this, and for the seeded default |

**`crm_deals`** gains:

| Column | Type | Notes |
|---|---|---|
| `owner_id` | `uuid null` | the deal's owner; null = unassigned |
| `assignment_source` | `text null` | check: null or one of the four; meaningful only while `owner_id` is set |

**`crm_pipeline_users`** gains a unique index on `(tenant_id, pipeline_id, user_id)`, the target for the foreign keys below.

**Foreign keys**
- `crm_deals (tenant_id, pipeline_id, owner_id) → crm_pipeline_users (tenant_id, pipeline_id, user_id) ON DELETE SET NULL (owner_id)`. An owner must be on that pipeline's access list. If the access row goes (removal, or the user being deleted, which cascades to it), the deal becomes unassigned instead of the delete failing. The app always offers Unassign or Transfer first (D9); this is the safety net. `SET NULL (column)` needs Postgres 15+ and is hand-written in the migration, like `clients.import_id`.
- `crm_pipelines (tenant_id, id, single_user_id) → crm_pipeline_users (tenant_id, pipeline_id, user_id) ON DELETE SET NULL (single_user_id)`. If the target loses access, the same statement that removes them also sets the rule to `manual` (D5).

**Indexes:** `crm_deals (pipeline_id, owner_id)` for per-user counts and tools; a partial index on `crm_deals (pipeline_id, created_at, id) WHERE owner_id IS NULL` for "oldest unassigned first".

**Migration:** generated with `pnpm db:generate`, with the two `SET NULL (column)` foreign keys hand-edited. Existing deals start unassigned, existing pipelines start on `creator`, and their `created_by` stays null (the creator was never recorded). Nothing to backfill.

---

### 4. Engine (`crm-assignment` service and repository)

Every write runs inside `TenantDb.run()`. Where order matters it takes the **pipeline row lock** (`FOR NO KEY UPDATE`, the same lock deal moves use), and wherever it can it does its work in **one statement**.

- **Eligible people** (`eligibleOwners`, one SQL fragment used everywhere, ordered by user id): pipeline access rows joined to users (`is_active`, `role <> 'owner'`) with the `crm` grant (`user_access` joined to `access_items.key = 'crm'`, active).
- **Picking owners for new deals:**
  - `creator`: the adder if eligible, else none
  - `manual`: none
  - `single_user`: the target if eligible, else none
  - `round_robin`: eligible[(cursor + i) mod count], then the cursor advances by the number of deals added

  No eligible people means the deals stay unassigned.
- **One place for new deals:** `CrmRepository.addExistingClients` computes each new deal's owner and source inside its insert statement, with the pipeline lock and the cursor update in the same statement. The Add deal form (`createDeal`), Existing import, Import data and Move to CRM all go through it.
- **Share** (round robin) / **Give** (single user): up to 500 of the oldest unassigned deals get owners in one statement under the pipeline lock. Round robin continues from the shared cursor and advances it. It returns `{ assigned, remaining, eligibleCount }`; a Give target who can't own deals gets 400.
- **Unassign:** up to 500 deals of one person (optionally only one source), or all deals of one source (Revert round robin is `source = round_robin` across everyone), locked with `FOR UPDATE`. Sets `owner_id` and `assignment_source` to null and returns `{ unassigned, remaining }`.
- **Transfer:** up to 500 deals of one person (optionally one source) move to another eligible person. Only `owner_id` changes; each deal keeps its `assignment_source`, and the rule is untouched. Returns `{ transferred, remaining }`. A target who isn't eligible gets 400.
- **Access list save:** people added must be able to use the CRM (active, with the `crm` grant, not the Owner). If anyone removed owns deals without a `handover`, it answers 409 with the counts. Otherwise it runs in three steps, in this order for the foreign keys:
  1. add the new people
  2. hand over the leavers' deals (unassign, or transfer to someone staying), and switch the rule to `manual` if the Single user target is leaving
  3. remove the leavers
- **Creating a pipeline:** records `created_by`, and adds the creator to the access list in the same transaction unless they're the Owner (alongside the people picked in the wizard).
- **Deleting a member:** any pipeline whose Single user target they were switches to `manual`. Their deals are unassigned by the owner foreign key when their access rows go.
- **Manual pick** (deal drawer): sets or clears one deal's owner. The new owner must be eligible. Source `manual`.

---

### 5. API (all under `/api/v1/crm`, behind `CrmPolicy`)

| Method | Path | Who | Body → response |
|---|---|---|---|
| `GET` | `/pipelines/:id/assignment` | pipeline viewers | → `{ rule, singleUserId, total, assigned, bySource, people: [{ userId, fullName, email, role, eligible, dealCount, bySource }], chunkSize: 500 }` (unassigned = total − assigned) |
| `PUT` | `/pipelines/:id/assignment-rule` | manage | `{ rule, singleUserId? }` → the overview. Rule only. |
| `POST` | `/pipelines/:id/assignments/share` | manage | `{ method: 'round_robin' \| 'single_user', userId? }` → `{ assigned, remaining, eligibleCount }`. Never reads or changes the rule. |
| `POST` | `/pipelines/:id/assignments/unassign` | manage | `{ userId?, source? }` (at least one) → `{ unassigned, remaining }` |
| `POST` | `/pipelines/:id/assignments/transfer` | manage | `{ fromUserId, toUserId, source? }` → `{ transferred, remaining }` (no UI yet) |
| `GET` | `/pipelines/:id/users` | manage | → `[{ userId, fullName, email, role, onList, eligible, dealCount }]` for everyone who could be on the list, plus anyone already on it |
| `PUT` | `/pipelines/:id/users` | manage | `{ userIds, handover?: { mode: 'unassign' \| 'transfer', toUserId? } }` → the new list. `handover` is required if a removed person owns deals: otherwise 409 with `owners: [{ userId, n }]`. |
| `PATCH` | `/deals/:id/owner` | manage | `{ ownerId: string \| null }` → the deal card |

The board, stage pages, search and deal endpoints add `ownerId`, `ownerName` and `assignmentSource` to every deal card.

---

### 6. Frontend

Code: `frontend/src/crm/components/assign/` (`AssignDealsDrawer`, `AccessUsersTab`, `DealAssignTab`, `rules.ts`), the shared runner `runInChunks` in `lib/crm.ts`, and the owner on `KanbanCard` and `DealDetailsDrawer`.

- **Entry point:** the **Assign deals** card in CRM › Actions opens the **Assign deals** drawer, a right-side sheet like the others. Its header holds the tabs **Access users** and **Deal assign**, the pipeline's name and close. The drawer can't be closed while a tool runs.
- **Access users tab:**
  - everyone who could be on the list (active, with CRM access, not the Owner), as raised `card-3d` rows: a tick, name, email, role and their deal count here
  - **Reset** and **Save access** in a footer pinned to the bottom of the drawer
  - saving when someone being removed owns deals opens "Their deals need a new home", naming them with their counts, with **Unassign them** and **Transfer to…** (a picker of eligible people staying)
- **Deal assign tab:**
  - tiles: **Total**, **Assigned**, **Unassigned**
  - four `card-3d` cards: **Round robin**, **Single user**, **Creator**, **Manual**. Each card's radio means "Use for new deals" and asks for confirmation ("Existing deals keep their owners."). The active rule's card is outlined in green and badged **New deals** (with the person's name for Single user).
  - **Round robin** and **Single user** fold open as cards, one at a time; a card stays open while one of its tools runs. **Creator** and **Manual** have no tools, so clicking their header picks the rule. Single user's radio, with nobody picked, opens that card to pick someone first.
  - **Round robin** card:
    - a folding list, "**Round robin rule for N users**", showing each person's round-robin deals as a green bar with the count and the unassign icon
    - **Share N unassigned** and **Revert round robin** (with a confirmation) under it
  - **Single user** card:
    - a folding list headed by the current target (initial, name, "Gets new deals") or "Choose a person", with "N people"
    - each person is a radio row with a green bar of their deals, the count, a small **New** tag on the target, and the unassign icon; clicking the picked person again unchecks them
    - picking someone shows a line about them, then **Assign N deals now** (Give) and **Use for new deals**
  - person lists open at least 10rem tall and scroll past 24rem. The unassign menu is drawn outside the list (positioned against the drawer), so scrolling lists never clip it.
- **Progress:** tools loop 500 per request with a progress bar in the card they were started from. An error shows in that card, and "Nobody here can receive deals right now" when nothing could be assigned.
- **Deal cards and the deal drawer:**
  - each card's bottom-left shows the owner's name (or "Unassigned") **in place of the "Added" date**, next to the View button; the added date stays in the deal drawer
  - in the drawer, an **Owner** row with a picker of eligible people and "Unassigned" (for people who can manage)
- **Read-only** for staff: the tabs show but every control is disabled, with a note that only the Owner and managers can change who owns deals.

---

### 7. Tests

**e2e against the real database** (`test/crm-assignment.e2e-spec.ts`). It builds a throwaway company: an Owner, a manager, staff a, b and c, staff n without the CRM grant, and a deactivated staff member i, all but the Owner on one pipeline.

| Test | What it proves |
|---|---|
| Eligibility | Only active people with CRM access on the list can own deals; never the Owner, n or i |
| Creator | The adder owns new deals; deals the Owner adds stay unassigned |
| Round robin on new deals | Two adds share 8 deals 2 each in user-id order, and the cursor wraps back to 0 |
| Single user | Every new deal goes to the target; an ineligible target is refused |
| Share and Give | Only unassigned deals are touched (9 shared as 3/2/2/2); Give refuses an ineligible person; the rule never changes |
| Unassign, Transfer, Revert | Transfer keeps each deal's source and the rule; Revert clears only round-robin deals; per-person unassign |
| Access list | Additions need CRM access; removing an owner of deals needs a handover; transfer moves them; removing the Single user target switches the rule to Manual |
| Manual pick and the foreign key | A hand-picked owner is `manual`; an ineligible pick is refused; the database refuses an owner who isn't on the list |
| Pipeline creator | A manager creating a pipeline is on its list with `created_by` set; the Owner isn't added |

**Unit tests:** the CRM service tests check that the Add deal form goes through the shared bulk-add statement, including reusing an existing client.

**Not covered yet:** deleting a member unassigning their deals (covered by the foreign key, but untested); a test that another company's people can't be added (RLS hides them, as the tenant-isolation suite shows for other tables); the frontend, which is typechecked but has no automated tests.

---

### 8. Acceptance criteria

- [ ] Choosing each rule asks for confirmation, persists after a reload, and changes only who gets **new** deals.
- [ ] Share 500 unassigned deals between 4 people: 125 each, with progress in the Round robin card; the rule doesn't change.
- [ ] Round robin the 500, then set Single user to one person: the 500 stay shared, and the next new deal goes to that person.
- [ ] A person's unassign icon offers this card's deals or all their deals; the counts in the menu and the confirmation match what's removed.
- [ ] Single user: pick someone, **Assign N deals now** gives them every unassigned deal without changing the rule; **Use for new deals** makes them the target; clicking the picked person again unchecks them.
- [ ] A manager who creates a pipeline is on its access list and can own its deals; the Owner creating one isn't added.
- [ ] Revert round robin clears only round-robin deals.
- [ ] Creator: a deal a manager or staff member adds is theirs; one the Owner adds stays unassigned. Manual: new deals stay unassigned.
- [ ] The Owner never appears as an owner option anywhere.
- [ ] Removing someone with deals from Access users offers Unassign and Transfer; Transfer keeps each deal's source and doesn't change the rule. Removing the Single user target switches the rule to Manual.
- [ ] A deactivated user keeps their deals and gets no new ones.
- [ ] The deal card and drawer show the owner; picking one in the drawer sets the source to manual.
- [ ] The drawer can't be closed while a tool runs, and confirming a rule inside it doesn't close it.
- [ ] A role without Assign deals doesn't see the card and gets 403 from every assignment route.

### Deal visibility

Added 2026-11-26. The company **Owner** sees every deal. **Managers and staff** see only deals whose `owner_id` is themselves, in pipelines they're on. Unassigned deals and other people's deals are hidden from them.

- **Where it applies:** the board (cards and column totals), loading more cards in a column, search, opening a deal, moving it, deleting it, Select › Delete, and the transfer tools (Select whole stage, Move, Add to another pipeline). A deal outside someone's scope answers 404, like a pipeline they aren't on.
- **Where it doesn't:** the Assign deals drawer keeps showing pipeline-wide counts, and its tools (Share, Give, Unassign, Transfer, the manual owner pick) still work on the whole pipeline for the Owner and managers; a role without Assign deals can't open it (D11). Deleting a pipeline still deletes all its deals, and the delete confirmation counts all of them.
- **Dragging:** a scoped person's drop position counts only the cards they see. The card goes just before their card at that index, or to the end of the stage. Cards they can't see keep their places.
- **Side effect:** a deal someone adds goes to whoever the pipeline's rule picks. Under Manual, or Round robin when it's someone else's turn, the deal leaves the person's board on the next refresh.
- **Code:** `DealScope` in `src/crm/crm.repository.ts` (null for the Owner, otherwise the person's id), used by `CrmService` and `CrmTransferService`.

---

## Part 3: Deal transfer

Moving deals to another pipeline, or adding them to another pipeline as well, by choosing whole stages. Part 3 of [Part 1: Core](#part-1-core).

- **Status:** **built 21 Nov 2026**: Move and Add to pipeline, from the Actions card, the board's Select menu and each card's options menu; plus bulk delete for Select. The manual checks in section 8 are pending.
- **Code:** backend `src/crm/crm-transfer.{repository,service,controller}.ts` and `dto/crm-transfer.dto.ts`; frontend `src/crm/components/DealTransferDrawer.tsx` and the shared `PipelineOption` picker
- **Tests:** `test/crm-transfer.e2e-spec.ts` (8 tests against the real database: deal ids beyond 100, Move order and positions, landing stage and duplicates, owners by target rule with the cursor, Add leaving the source and creating new deals, the error cases, a 500-deal chunk, bulk delete limited to the person's own deals in visible pipelines)
- **Reference:** the earlier ERP's `explorewings/docs/crm-deal-transfer.md` (WI-2 Move, WI-3 Add) and its code: `erpnestbackend/src/crm/crm-deals.service.ts` (`transferDeals`, `listDealIdsByStages`) and `erpfrontend/src/crm/components/deal-transfer-drawer.jsx`. The behaviour carries over; the changes are in section 2.
- **Related:**
  - [Part 2: Deal assignment](#part-2-deal-assignment): owners, rules and eligibility, which this reuses
  - [performance.md](performance.md): one statement per chunk, 500 per request
- **Backend:** NestJS · Drizzle · PostgreSQL (Neon) with row-level security through `TenantDb.run()`
- **Frontend:** React · TanStack Query · the drawer shell and `card-3d` rows (see `frontend/DESIGN.md`)

**Where it lives:** CRM › **Actions** › **Deal transfer** card. The card is a menu, like Manage pipeline: **Add to pipeline** or **Move to pipeline** opens the drawer for that action.

---

### 1. The model in one paragraph

**Move** re-points existing deals to another pipeline and a landing stage there; the source pipeline loses them. **Add to another pipeline** leaves the source deals untouched and creates a **new** deal for each client in the target. Deals are chosen by **whole stages** of the current pipeline: every deal in them, not only the cards loaded on the board. A client already in the target is **skipped and reported**, because a client has at most one deal per pipeline. Owners don't travel: they're cleared, and only a target pipeline using **Round robin** or **Single user** gives the deals owners again. The work runs 500 deals per request, each request one SQL statement, with progress.

---

### 2. Decisions

| # | Decision |
|---|---|
| T1 | **Move** = the same deal row gets the target pipeline and landing stage; the source loses it. `created_by` and `created_at` stay. |
| T2 | **Add to another pipeline** = a **new** deal row for the same client in the target, with `created_by` = whoever does it; the source deal is untouched. The UI never says "copy" (the API's mode is `copy`). |
| T3 | **Landing stage:** chosen in the target pipeline; default = its first stage. A stage from another pipeline is 400. A target with no stages is 400. |
| T4 | **Selection by stage:** the user ticks stages of the current pipeline. **Every** deal in them that the person can see is transferred (the Owner: all of them; a manager: only their own, see T13), including those beyond the 100 per column loaded on the board. Stage counts come from the board (its true totals); the deal ids come from a dedicated endpoint at submit time. "Select by fields" shows as **Coming soon**. |
| T5 | **Owners on arrival** *(confirmed: as in the reference)*: cleared. A target on **Round robin** or **Single user** assigns them again, through the same eligibility check and round-robin cursor as everything else. A target on **Creator** or **Manual** leaves them **unassigned**: the person transferring doesn't become the owner. `assignment_source` = the target's rule when an owner is set, otherwise null. The result says how many were left unassigned. |
| T6 | **Duplicates:** a client already in the target is skipped and named in the result; the rest of the chunk goes through. A duplicate that slips in concurrently is skipped by the unique key, never an error. |
| T7 | **One source, another target:** all deals in a request must come from one pipeline (400 otherwise); the target must differ from it (400 otherwise). Both must be visible to the person (404 otherwise, so nothing leaks). |
| T8 | **Who can transfer** *(for now)*: the existing CRM `manage` check (Owner and managers, in pipelines they can see: both source and target). Permissions for every CRM action will be set from System settings later. |
| T9 | **500 deals per request**, each request one statement under the locks below, looping until done, with progress (see [performance.md](performance.md)). |
| T10 | **Positions:** moved or added deals go to the end of the landing stage, in their source order (source stage, then their position there). Gaps left in the source stages are harmless: order is by position, and the next drag renumbers that stage. |
| T11 | **Scope (confirmed):** the Deal transfer drawer, by stage. Not in this version: single-deal transfer from a card (with owner options), the board's **Select** toolbar actions, the card menu items, and the client activity log (we don't have one). |
| T12 | **The action is chosen on the card (confirmed 21 Nov):** the Deal transfer card is a menu card, like Manage pipeline, with **Add to pipeline** and **Move to pipeline**. Each opens the drawer set to that action, titled with it. Retargeting (a third option in the original idea) isn't wanted. The reference's "How to select deals" step (By stage / By fields) is dropped (23 Nov): the drawer opens on the stages. Move was built first, then Add, on the same endpoint and drawer. |
| T13 | **Own deals only (2026-11-26):** for managers, stage selection, Move and Add take only the deals they own; anyone else's deals sent in a request count as missing. The Owner can transfer any deal. Select › Delete follows the same rule for managers and staff. See [Deal visibility](#deal-visibility). |

---

### 3. Data model

**No schema change.** Transfer uses existing columns: `crm_deals.pipeline_id`, `stage_id`, `position`, `owner_id`, `assignment_source` and `created_by`. The per-company foreign keys already guarantee, inside the same statement:
- the landing stage belongs to the target pipeline: `(tenant_id, pipeline_id, stage_id)` → stages
- any owner is on the target's access list: `(tenant_id, pipeline_id, owner_id)` → `crm_pipeline_users`
- one deal per client per pipeline: the unique key `(tenant_id, pipeline_id, client_id)`

---

### 4. Engine (`crm-transfer` service and repository)

Every request runs inside `TenantDb.run()`.

- **Deal ids by stage** (`dealIdsByStages`): the ids of every deal in the chosen stages of one pipeline that the person can see (`DealScope`: all for the Owner, their own for anyone else), in source order (stage position, then deal position, then id). One query.
- **Transfer one chunk** (`transfer`): one statement doing all of the following.
  1. **Lock**, in a fixed order so two transfers can't deadlock:
     - both pipelines, ascending by id (`FOR NO KEY UPDATE`, the same lock deal moves and bulk adds take)
     - then the chunk's deals (`FOR UPDATE`)
  2. **Check** that every deal is from one source pipeline, that the target differs, and that the landing stage belongs to the target (default: its first stage). Deals that no longer exist, or that the person doesn't own (unless they're the Owner), are counted as missing.
  3. **Skip** deals whose client already has a deal in the target, returning their client names.
  4. **Pick owners** for the rest only if the target uses Round robin or Single user, using `eligibleOwners` (the shared definition from deal assignment). Round robin continues from the target's cursor and advances it, exactly like the bulk add.
  5. **Write:**
     - **Move:** one `UPDATE … FROM` setting pipeline, stage, position (end of the landing stage), owner and source.
     - **Add:** one `INSERT … SELECT` of new deals for the same clients, with `created_by` = the person, the same owners and positions, and `ON CONFLICT DO NOTHING`.
  6. **Return** `{ moved | added, unassigned, missing, skipped: [{ dealId, clientName }] }`.
- **Reuse:** Add is close to the existing `CrmRepository.addExistingClients` (it takes client ids, skips clients already there, appends positions and applies the rule). The difference is the owner policy (T5: Creator doesn't assign). It either takes an `ownerPolicy: 'rule' | 'transfer'` option or shares its SQL pieces with the new statement, whichever keeps both readable.

---

### 5. API (all under `/api/v1/crm`, behind `CrmPolicy`)

| Method | Path | Who | Body → response |
|---|---|---|---|
| `GET` | `/pipelines/:id/deal-ids?stageIds=a,b` | pipeline viewers | → `{ ids }`: every deal in those stages that the person can see (their own, unless they're the Owner), in source order. 1–100 stage ids; a stage of another pipeline is ignored; an invisible pipeline is 404. |
| `POST` | `/deals/delete` | pipeline viewers (`use`) | `{ dealIds (1–500, unique uuids) }` → `{ deleted, missing }`. One statement; only deals the person can see are deleted (the Owner: any; anyone else: deals they own in pipelines they're on), the rest count as missing. Used by the board's Select › Delete. A single card's Delete uses the existing `DELETE /deals/:id`. |
| `POST` | `/deals/transfer` | manage | `{ mode: 'move' \| 'copy', dealIds (1–500, unique uuids), targetPipelineId, targetStageId? }` → `{ mode, moved?, added?, unassigned, missing, skipped: [{ dealId, clientName }] }` (`moved` for Move, `added` for Add) |

Errors: mixed source pipelines, the same pipeline as target, or a landing stage outside the target are 400; an invisible source or target is 404; a staff member is 403.

After a transfer, the board, the pipeline list and the assignment overview are refetched.

---

### 6. Frontend

- **Entry points**, all opening the same `DealTransferDrawer`; Add and Move appear only for the Owner and managers (T8):
  - **Actions › Deal transfer:** a menu card (the shared `MenuCard`, also used by Manage pipeline) with **Add to pipeline** and **Move to pipeline**. Deals are chosen by whole stages, through both steps.
  - **Board › Select:** the Select button's menu offers **Move to pipeline**, **Add to pipeline** and **Delete** for the ticked cards. Move and Add pass those deal ids (`dealIds` prop): the drawer opens at Destination with no steps strip, and select mode ends when the run finishes.
  - **Card options:** the settings icon on each card opens a floating menu (`DealOptionsMenu`, portaled so the scrolling column can't clip it) with **Add to pipeline**, **Move to pipeline** and **Delete** for that one deal. Add and Move open the drawer at Destination like Select.
- **The drawer** opens set to the chosen action, a right-side sheet like the others. It can't be closed while running.
  - **Header:** **Add to pipeline** or **Move to pipeline** (with its icon), the source pipeline's name, and close.
  - **Steps strip:** **Stages · Destination**, with done steps ticked and the current one in green. (Selecting **By fields** was dropped on 23 Nov; deals are chosen by stage only.)
  - **Step 1, "Choose stages":** a raised row per stage with its deal count (the true total, not just loaded cards), and **Clear**. Empty stages are disabled.
  - **Step 2, "Destination":**
    - a line that follows the action ("The deals leave ‹source›…" or "The deals stay in ‹source›; new deals for the same clients go to…")
    - the other pipelines as radio rows; the chosen one folds open to **Land in stage**, a radio list of its stages with the first preselected (the shared `PipelineOption` picker)
  - **Owner notice:** once a target is picked, a strip above the footer reads the target's assignment rule live: Round robin ("shared in turn between N people"), Single user ("every deal will go to ‹person›"), or Creator / Manual / nobody eligible ("will arrive unassigned"). Move adds "Their current owners are reset."
  - **Footer:** "N deals selected" on the left; **Cancel** / **Back**, then **Next**, then **Add N deals** or **Move N deals** on the right.
- **Running:** fetches the ids for the chosen stages, then sends 500 per request with a progress bar, "Moving / Adding X of Y deals…". A failure shows "Stopped after N deals", the error and **Try again** (which carries on from the failed chunk).
- **Result:** the success panel, "Moved N deals" ("Now in ‹target› › ‹stage›") or "Added N deals" ("Added to …"), then notes:
  - owners: "Owners were reset, so these deals are unassigned." (Move) or "The new deals are unassigned." (Add), or how many when the target's rule assigned some
  - skipped because already in the target, with names
  - no longer existed

  Then **Done**.

---

### 7. Tests

**e2e against the real database** (a throwaway company, like `test/crm-assignment.e2e-spec.ts`):
- **Move:** deals leave the source and appear in the target's landing stage, at the end, in source order; `created_by` is kept.
- **Add:** source deals untouched; new deals in the target with `created_by` = the person.
- **Stage selection:** `deal-ids` returns every deal in the chosen stages, including more than 100 in one stage.
- **Duplicates:** a client already in the target is skipped and named; the rest go through.
- **Owners:**
  - Round robin and Single user targets assign through the target's eligibility, and the cursor advances
  - Creator and Manual targets leave deals unassigned and count them
- **Errors:** mixed source pipelines, the same pipeline, and a landing stage of another pipeline are 400; another company's or an invisible pipeline is 404.
- **Size:** a 500-deal chunk goes through in one statement.

**Unit:** the service's checks (mixed sources, same pipeline, the landing stage default).

---

### 8. Acceptance criteria

- [ ] Move: the deals disappear from the source board and appear in the target at the chosen landing stage.
- [ ] Add to another pipeline: the source cards stay; new deals appear in the target at the chosen stage.
- [ ] Choosing a stage transfers **every** deal in it, including those beyond the 100 loaded on the board.
- [ ] A client already in the target is skipped and named in the result; the rest go through.
- [ ] Owners: a Round robin or Single user target assigns them; Creator and Manual targets leave them unassigned, and the result says how many.
- [ ] Mixed sources, the same pipeline, or a stage of another pipeline give 400; staff get 403; invisible pipelines give 404.
- [ ] While running, the drawer can't be closed and shows progress; a failure says how many were transferred and offers Try again.
- [ ] Afterwards, the board, pipeline counts and Assign deals overview are up to date.

---

## Part 4: Permissions

Who may do what in the CRM beyond opening the menu. App-wide, so the full design is its own doc: **[role-permissions.md](role-permissions.md)**.

- **Status:** built and merged 22 Dec 2026 (phase 2, item 1).
- **Model:** fixed roles (Manager, Staff). The Owner sets each role's menus and actions in Admin › Users › Roles; the Owner holds everything.
- **In the CRM:** actions such as deleting deals, transferring, managing pipelines and stages, the assignment tools and changing a deal's owner are role permissions checked with `@Can`, on top of the pipeline access list (both must allow).
- **Deal visibility is unchanged:** managers and staff see only the deals they own ([Deal visibility](#deal-visibility)).
- **Follow-ups** add `calendar.followup` (Part 6).

---

## Part 5: Deal history and remarks

Every deal gets a **History**: what happened to it, who did it and when. Every
deal also gets a **Remarks** field; when remarks are replaced, the old text goes
into the history. Planned 23 Dec 2026.

- **Status:** built 23 Dec 2026 (see §8 for how it differs from the first draft).
- **Related:** [Part 1: Core](#part-1-core), [crm-todo.md](crm-todo.md), [Part 2: Deal assignment](#part-2-deal-assignment), [role-permissions.md](role-permissions.md), [reports-module.md](reports-module.md) (same pattern as report logs)

---

### 1. Decisions (agreed 23 Dec 2026)

| # | Decision |
|---|---|
| H1 | **Move keeps the deal; Add makes a new one.** Moving to another pipeline is the same deal continuing its journey: its history moves with it and logs "Moved". Adding to another pipeline copies the deal under a new id. The **original** logs only "Added to ‹pipeline›"; the **new** deal starts its own history with "Copied from ‹pipeline›", which links back to the original. |
| H2 | **A copy starts with blank remarks** and its own history; it carries nothing over from the original's history. |
| H3 | **Remarks:** one text field on the deal showing the latest remarks. Saving new remarks logs "Remarks updated" holding the **previous** text, so history keeps every earlier version. Clearing logs the previous text too. |
| H4 | **Who sees history and edits remarks:** anyone who can see the deal (the Owner sees every deal; managers and staff see deals assigned to them). No new permission. |
| H5 | **Every entry stores its actor.** Changes with no person behind them (auto-assign rule, losing pipeline access) are logged as **Automatic**, with the person who triggered them when there is one. |
| H6 | **Names as they were:** each entry stores pipeline, stage and person names at the time, so history stays true after renames and deletions. |
| H7 | **Client edits count as deal edits:** editing a client (name, phone, email, …) logs "Details edited: ‹fields›" on every deal of that client. |
| H8 | **Deleting a stage** that moves its deals logs a stage change on each, noting the stage was deleted. |
| H9 | **Not logged:** reordering cards inside the same stage. |
| H10 | **Deleting a deal deletes its history.** A copy keeps its own history; its "Copied from" link then shows the original as deleted. |
| H12 | **History pages:** 50 entries at a time, newest first. A **Load more** button fetches the next 50 from the server. |
| H11 | **Existing deals** get one "Created" entry dated when they were created, by whoever created them, so no history starts empty. |

### 2. What gets logged

| Action | When | Details stored |
|---|---|---|
| `created` | Deal added manually, from Clients, or from an import | pipeline, stage, how (manual / clients / import) |
| `stage_changed` | Dragged or set to another stage in the same pipeline; or its stage was deleted (H8) | from stage, to stage, `stageDeleted?` |
| `moved` | Moved to another pipeline (same deal) | from pipeline + stage, to pipeline + stage |
| `added_to_pipeline` | On the **original**, when it's added (copied) to another pipeline | target pipeline + stage, new deal id |
| `copied_from` | First entry of the **new** deal | source pipeline + stage, source deal id |
| `owner_changed` | Assigned, unassigned, reassigned: by hand, Share, Give/Transfer, auto-assign rule, or losing access | from person, to person, `source` (manual / share / transfer / rule / access_removed / user_removed) |
| `remarks_updated` | Remarks saved with a different value | previous text (H3) |
| `client_edited` | The deal's client was edited (H7) | changed field names |

Actor: `actor_id` (null for Automatic, plus `details.automatic = true`), and the actor's name at the time (H6).

### 3. Data

- **`crm_deals`:**
  - adds `remarks text`, at most 2000 characters;
  - adds `source_deal_id uuid`, the deal it was copied from (H1). It's set to null if that deal is deleted, which is the "deleted" state in H10.
- **`crm_deal_logs`** (new, RLS):
  - columns: `id`, `tenant_id`, `deal_id` (FK cascade, H10), `action` (check list above), `actor_id` (FK set null), `actor_name`, `details jsonb`, `created_at`;
  - index on `(deal_id, created_at)`;
  - the tenant role gets SELECT and INSERT only, so the log can't be edited.
- **Writes happen in the same statement** as the change: data-modifying CTEs, as with report logs. A bulk move of 200 deals is still one round trip, and an entry can't exist without its change or the change without its entry.
- **Backfill (H11):** one `created` entry per existing deal, using its `created_at` and `created_by`.

### 4. Where each entry is written

| Code path | Logs |
|---|---|
| `crm.repository.addExistingClients`, `POST deals`, `POST deals/bulk`, import into a pipeline | `created` (+ `owner_changed` if auto-assigned on arrival) |
| `PATCH deals/:id` → `placeDeals` | `stage_changed` when the stage differs (not reorders, H9) |
| Stage delete that moves deals | `stage_changed` with `stageDeleted` |
| `crm-transfer.repository.move` | `moved` |
| `crm-transfer.repository.copy` | `added_to_pipeline` on originals, `copied_from` on new deals |
| `crm-assignment`: `setDealOwner`, `distribute` (Share), `reassign` (Transfer), `handOver`/`removeMembers`, `releaseSingleUser` | `owner_changed` with the matching `source` |
| `clients.repository.update` | `client_edited` on each of the client's deals |
| New `PATCH crm/deals/:id/remarks` | `remarks_updated` |

### 5. API

- `GET /crm/deals/:id/history?cursor=`: newest first, **50 per page**, for anyone who can see the deal (H4). Keyset paging on `(created_at, id)`: the response is `{ items, nextCursor }`, with `nextCursor` null on the last page.
- `PATCH /crm/deals/:id/remarks` with `{ remarks: string | null }`: same visibility check. A no-op save (same text) logs nothing.
- The deal response gains `remarks` and `copiedFrom: { dealId, pipelineName } | null`.

### 6. Frontend

- **Deal details drawer:** **Details | History** tabs in the header, like the report drawer.
  - **Details:** gets a Remarks box with Save.
  - **History:** a timeline, newest first, 50 at a time with a **Load more** button. Each line is an icon, a sentence ("Anu moved this deal from Sales › Lead to Renewals › Contacted"), and the time. Remarks entries show the previous text in a quote box. "Copied from" links to the original when it still exists and the viewer can see it.
- Automatic entries read "Automatically assigned to Anu (round robin)".

### 7. Build order

1. Migration: `remarks`, `source_deal_id`, `crm_deal_logs`, backfill.
2. Log writes in every path in §4, with unit tests for the move/add split (H1) and remarks (H3).
3. History and remarks endpoints.
4. Drawer tabs, Remarks box, History timeline.
5. Update the CRM docs (now this file).

### 8. As built

- **Triggers, not code paths.** Postgres triggers write every entry, instead of each repository statement:
  - `crm_deal_log_insert` and `crm_deal_log_update` on `crm_deals`;
  - `crm_deal_log_client` on `clients`.

  This covers every path in §4 with no extra round trips. It also covers foreign-key actions: a person removed from a pipeline, or deleted, has their deals unassigned by `ON DELETE SET NULL`. The trigger sees `pg_trigger_depth() > 1` and logs those as **Automatic** with source `access_removed`.
- **Actor:** a global `RequestContextInterceptor` keeps the signed-in user in `AsyncLocalStorage`. `TenantDb.run` copies it into `app.user_id` in the same `set_config` statement that already sets the tenant. Entries with no user are marked `automatic`.
- **Copies:** `copy()` now writes `source_deal_id`. The trigger then logs `copied_from` on the new deal and `added_to_pipeline` on the original.
- **Origin of added deals:** the `created` entry stores `origin`: `form` (added by hand), `clients` (Clients page) or `import`, plus `importName` (the client's import). The add statement sets `app.deal_origin` in a CTE that the insert depends on. The AFTER trigger reads it once the rows are in, so it costs no extra round trip. `POST /crm/deals/bulk` takes `origin: 'clients' | 'import'` (default `clients`).
- **Owner on arrival** is folded into the `created`, `copied_from` and `moved` entries (`owner`, `rule`, `ownerFrom`), not a separate `owner_changed`.
- **Ordering:** entries use `clock_timestamp()`, so several changes in one transaction keep their order.
- **H8 doesn't apply today.** A stage must be empty before it can be deleted, so no deals are moved by a delete. If that changes, the update trigger logs the stage change by itself.
- **Backfilled `created` entries** carry `{ backfilled: true }` only. Their pipeline and stage at creation aren't known.
- **"Copied from"** shows the original's pipeline name in the drawer's Details tab and in the History line. It isn't a link yet: opening a deal from another pipeline needs the board to switch pipelines.
- **API:**
  - `GET /crm/deals/:id/history?cursor=` returns `{ items, nextCursor }`, 50 per page; a bad cursor gets 400.
  - `PATCH /crm/deals/:id/remarks` sets or clears the remarks.
  - `GET /crm/deals/:id` adds `remarks` and `copiedFrom`.
- **Code:**
  - backend: migration `*_crm_deal_history`, `db/request-context*.ts`, and `crm.repository` (`dealExtras`, `setRemarks`, `dealHistory`);
  - frontend: `crm/components/DealHistory.tsx`, and the `DealRemarks` box in `DealDetailsDrawer.tsx`.

---

## Part 6: Follow-ups

A **follow-up** is a dated reminder to contact a client about one CRM deal. It
lives on the Calendar as a fourth event type, next to announcements, meetings
and tasks. Every step it goes through is also written into that deal's
**History**. Planned 23 Dec 2026.

- **Status:** built 23 Dec 2026, including phase 2 (Create follow-up in the deal drawer). See §9.
- **Reference:** `rishebss/suite-backend/event_calendar` and `suite-frontend/src/modules/calendar`. That app is single-company and stores follow-ups in its `CalendarTodo` model (`FollowUpTabForm`, `UpdateFollowUpModal`). Ported here to our multi-tenant calendar, role permissions and deal history.
- **Related:** [calendar-module.md](calendar-module.md), [calendar-plan.md](calendar-plan.md), [Part 5: Deal history](#part-5-deal-history-and-remarks), [role-permissions.md](role-permissions.md), [Part 2: Deal assignment](#part-2-deal-assignment)

---

### 1. Decisions (agreed 23 Dec 2026)

| # | Decision |
|---|---|
| F1 | **Calendar first.** Follow-up is a new `calendar_events` type, built and used from the Calendar. Creating one from the deal drawer comes in phase 2. |
| F2 | **Always about a deal.** Every follow-up links to one CRM deal, which gives the pipeline and the client. The link is required and never changes. |
| F3 | **Light statuses** (as in the reference): **Follow-up** → **Completed** / **Failed** / **Cancelled**. No review step and no hold. |
| F4 | **Failed by the clock, recorded lazily.** A Follow-up whose time passes is Failed. There's no background job. When anyone next loads the calendar or the deal, overdue follow-ups are saved as Failed and logged **Automatic**, dated at their due time. History is right by the time anyone looks. |
| F5 | **Creation flow** (from the user's description and the reference form). Fields are in order, and each one unlocks the next. See §3. |
| F6 | **Who can be assigned.** Only people on the chosen pipeline's access list, the people who can own deals there. The Owner can't be assigned. |
| F7 | **Assigning others needs the Clients menu.** The Owner assigns anyone (F6). A manager **or staff member** with the Clients menu does the same. Without it, the assignee is locked to themselves, and the form shows an alert: *"You can only assign follow-ups to yourself because you don't have access to Clients."* |
| F8 | **Permission:** a new **Calendar › Create follow-ups** (`calendar.followup`), on by default for Manager and Staff. Creating also needs the CRM menu (`crm`). |
| F9 | **Visibility like tasks:** the creator, the assignee and the Owner see and act on a follow-up. Anyone who can see the deal sees its follow-up entries in the deal's History. |
| F10 | **Deal history:** scheduling, rescheduling, editing, reassigning, completing, failing (by hand or automatically), giving a failed reason, cancelling and deleting a follow-up all write an entry on its deal. |
| F11 | **The assignee follows the deal's owner.** When a deal's owner changes, its open follow-ups (follow_up or failed) move to the new owner, and the deal's History logs it. |
| F15 | **Changing a deal's owner asks first when it has open follow-ups.** *Unassigning* the deal **cancels** them (reason "Deal unassigned"). *Reassigning* it **moves** them to the new owner (F11). Either way, the person sees an alert naming how many open follow-ups are affected, and must confirm. Applies to the deal drawer's owner picker and the bulk tools (Unassign, Transfer, Share), with the total across the batch. When someone loses pipeline access their deals are unassigned, so those follow-ups are cancelled too; the access-list editor already confirms that hand-over, and its alert adds the count. |
| F12 | **Deleted assignee → cancelled.** If the assignee's account is deleted, their open follow-ups are cancelled automatically, with reason "Assignee removed", and logged. (Not handed to the creator as tasks are.) |
| F13 | **Failed follow-ups:** only the creator or the Owner can reschedule one. The assignee can state a **failed reason** on any failed follow-up, including one the clock failed. |
| F14 | **Deleting a deal deletes its follow-ups.** No new check is needed: deleting a deal already needs the Delete deals permission and either being the Owner or having the deal assigned to you on a pipeline you can access (D11). Its follow-ups go with it, along with their calendar logs. |

### 2. Statuses and steps

Stored statuses: `follow_up`, `request_cancelation`, `completed`, `failed`, `cancelled` (a pending cancel request counts as open: it moves with the deal's owner and is cancelled on unassign). F4 also works out `failed` from the clock on every read. The stored value catches up on the next read that saves it.

Roles in the table below:
- **A:** the assignee
- **C:** the creator
- **O:** the Owner, who holds every creator right, as with tasks (T2)

| From | Step | To | Who | Inputs |
|---|---|---|---|---|
| follow_up | **Complete** | completed | A, C, O | outcome remarks (required) |
| follow_up | **Mark failed** | failed | A, C, O | failed reason (required) |
| failed | **Give failed reason** | (same) | A | failed reason (required); also for clock-failed ones (F13) |
| follow_up, failed | **Cancel** | cancelled | C, O | reason (required) |
| follow_up, failed | **Ask to cancel** | request_cancelation | A (not when also C/O) | reason (required) |
| request_cancelation | **Allow cancel** | cancelled | C, O | — (keeps the asked reason) |
| request_cancelation | **Decline** | back to follow_up / failed | C, O | — |
| request_cancelation | **Withdraw** | back to follow_up / failed | A | — |
| follow_up, failed | **Reschedule** | follow_up | C, O | new date and time (future); clears the failed reason |
| failed | **Complete late** | completed | A, C, O | outcome remarks (required) |
| completed, cancelled | **Reopen** | follow_up | O | new date and time (future) |

**On its day:** the assignee can Complete or Mark failed only from the start of the follow-up's day, in the company timezone (or later, as Complete late). Before then they can only ask to cancel. The creator and the Owner aren't held to the day. The API returns `dueDayStart` with each follow-up.

Following the reference, only the creator (and the Owner) can reschedule a **failed** follow-up (F13). The assignee can't un-fail it by moving the date, but can state why it failed.

- **Editing:** C or O, while follow_up or failed. They can change the title, notes, date (that change is a reschedule) and assignee, within F6 and F7. The deal can't be changed (F2).
- **Deleting:** C while follow_up or cancelled; O at any time. The deal's History keeps a "deleted" entry.

### 3. Creating a follow-up (Calendar › New event › Follow-up)

| # | Field | Rule |
|---|---|---|
| 1 | **Title** | Required, at most 200 characters. |
| — | **Status** | Shown as **Follow-up**; fixed on creation. |
| 2 | **Pipeline** | The pipelines this person can see (the Owner sees all). Unlocks Assignee. |
| 3 | **Assign to** | People on that pipeline's access list (F6). Locked to yourself without the Clients menu, with the alert (F7). Changing the pipeline clears it. Unlocks Client. |
| 4 | **Client** | Searchable. Only deals **in that pipeline owned by the chosen assignee**. Picking one sets the deal. Changing the pipeline or assignee clears it. |
| 5 | **Date and time** | Required and in the future. Defaults to 10:00 on the picked day (or an hour from now if that's passed), in the company timezone. |
| 6 | **Notes** | Optional, at most 2000 characters. |

The server checks every rule again:
- the pipeline is visible to the creator;
- the assignee is on its access list and can use the CRM, or is the creator when F7 locks them;
- the deal is in that pipeline and owned by the assignee;
- the time is in the future;
- the creator has `calendar.followup` and `crm`.

### 4. Data

- **`calendar_events`:**
  - adds type `followup`, so `CALENDAR_EVENT_TYPES` and the type, status and shape checks are updated;
  - follow-up statuses: `follow_up | completed | failed | cancelled`;
  - **`ends_at` is the follow-up time** (as `ends_at` is a task's deadline); `starts_at` is when it was created;
  - reuses `assignee_id`, `completion_remarks` and `cancel_reason`, and adds `failed_reason`;
  - adds **`deal_id`** (required for follow-ups, null for other types), a same-company FK to `crm_deals`.
- **Deal deleted (F14):** `deal_id` references the deal `ON DELETE CASCADE`, so its follow-ups and their calendar logs are deleted with it. Who may delete a deal doesn't change: Delete deals permission, plus the Owner or the deal's assignee.
- **Deal moved to another pipeline:** the follow-up stays with it (same deal). Its pipeline is always read from the deal.
- **Deal's owner changes (F11, F15):** the deal-history trigger on `crm_deals` also updates the deal's open follow-ups.
  - A new owner: they move to that owner and log `followup_reassigned`.
  - No owner: they're cancelled with reason "Deal unassigned" and log `followup_cancelled`.
  - Both are automatic, with the deal's change as the cause. This covers every path: manual pick, Share, Transfer, Unassign, access removal and moves.
  - **Confirmation:** the API that changes owners returns `409 followups_affected` with `{ count, effect: 'move' | 'cancel' }` unless the request says `confirmFollowups: true`. The UI shows the alert and repeats the request with that flag.
- **Assignee deleted (F12):** a trigger cancels their open follow-ups (reason "Assignee removed") and logs `followup_cancelled` (automatic) on each deal.
- **Deal history:** a trigger on `calendar_events` (type `followup`, deal set) writes `crm_deal_logs`, in the same statement as the change, as with the other deal triggers. New actions:
  - `followup_scheduled` (title, due, assignee)
  - `followup_rescheduled` (from, to)
  - `followup_edited` (fields)
  - `followup_completed` (remarks)
  - `followup_reassigned` (from, to; automatic when the deal's owner changed)
  - `followup_failed` (reason, or Automatic)
  - `followup_failed_reason` (the assignee's reason on a failed follow-up)
  - `followup_cancelled` (reason)
  - `followup_reopened`
  - `followup_deleted`
- **Lazy failure (F4):** calendar reads and the deal read run one data-modifying CTE that sets overdue `follow_up` rows to `failed`. It's folded into the same statement, so there's no extra round trip. The trigger logs that as Automatic, with `created_at` = the follow-up's due time.
- `calendar_event_log` keeps logging follow-up steps, as for other events.

### 5. API

- `POST /calendar` takes `{ type: 'followup', title, description?, dueAt, dealId, assigneeId }`. The server derives the pipeline from the deal.
- `PATCH /calendar/:id` takes `{ version, action, ...inputs }` for a step (`complete`, `fail`, `cancel`, `reschedule`, `reopen`), or `{ version, title?, description?, dueAt?, assigneeId? }` for an edit.
- **Form data:**
  - `GET /calendar/followup/pipelines` lists the pipelines you can pick.
  - `GET /calendar/followup/assignees?pipelineId=` returns the access list, or just you under F7, plus `selfOnly: boolean` for the alert.
  - `GET /calendar/followup/deals?pipelineId=&assigneeId=&q=` lists deals in the pipeline owned by that person, 20 per search.
- **Response:** a follow-up adds `dealId`, `clientName`, `pipelineId`, `pipelineName`, `assigneeId`, `assigneeName`, `failedReason`, `completionRemarks`, `cancelReason`, and `permissions.actions`.

### 6. Frontend

- **New event menu:** adds **Follow-up** when the person has `calendar.followup` and `crm`.
- **Form:** the cascade in §3, with disabled fields until their turn and the self-only alert badge (F7).
- **On the calendar:** shown on its date, sorted by time. Its card shows the time, the client's name and its status (Follow-up blue, Completed green, Failed muted red, Cancelled grey, matching the reference's colours in our tokens).
- **Drawer:**
  - a Status dropdown offering only the steps the server allows this viewer, with each step's inputs;
  - details: client and deal, pipeline, assigned to, created by, due, notes, outcome, reason;
  - Edit and Delete in the footer.
- **Owner changes with open follow-ups (F15):** the owner picker and the bulk tools show an alert before saving. For example: "This deal has 2 open follow-ups. Unassigning it will cancel them." or "…will move them to Ravi." The alert has **Cancel** and **Confirm** buttons.
- **Deal drawer History:** shows the follow-up entries, e.g. "Anu scheduled a follow-up "Call about quote" for 26 Dec, 10:00 (assigned to Ravi)".

### 7. Build order

1. Data: migration (type, statuses, `deal_id`, `failed_reason`, checks), the deal-history trigger, deal-delete handling, and the `calendar.followup` permission (seeded for Manager and Staff).
2. Backend: create and step rules (a small table like `task-workflow.ts`), F6/F7 checks, lazy failure, the form-data endpoints, and unit tests.
3. Calendar UI: New event › Follow-up form, cards, drawer, and Admin › Manage toggle.
4. Deal history lines for follow-up actions.
5. Phase 2: "Schedule follow-up" in the deal drawer, with the pipeline, assignee and client already filled in.

### 8. Open questions

Moved to [crm-todo.md](crm-todo.md).

### 9. As built (23 Dec 2026)

- **Migration** `20261223094033_calendar_followups`:
  - adds `deal_id` (FK, ON DELETE CASCADE) and `failed_reason`, with checks: exactly follow-ups have a deal; only follow-ups have a failed reason;
  - adds the `calendar.followup` permission, seeded for every role that has Calendar;
  - the history trigger `crm_deal_log_followup` (AFTER INSERT/UPDATE on `calendar_events`, follow-ups only) writes the F10 entries;
  - `crm_followups_follow_owner(deal, owner)` is called from `crm_deal_log_change()` when a deal's owner changes, which covers every path (F11, F15);
  - `users_cancel_calendar_followups` (BEFORE DELETE on users) cancels open follow-ups with "Assignee removed" (F12).
- **Lazy failure (F4):** `calendar.repository.ts` `lazyFail` CTE runs in the list and one-event reads; `CrmRepository.failOverdueFollowups` runs before the first History page (one extra statement there, first page only). The version is **not** bumped, so a step sent from an earlier read still applies.
- **Rules:** `src/calendar/followup-rules.ts` (pure, tested in `followup-rules.spec.ts`).
- **API:** as §5, except **the time field is `dueAt`** on create and edit, and the step for the assignee's reason is `failed_reason`. Form data: `GET /calendar/followup/pipelines | assignees | deals`.
- **F15:**
  - `PATCH /crm/deals/:id/owner` and `POST /crm/pipelines/:id/assignments/unassign | transfer` answer `409 followups_affected { count, effect }` unless `confirmFollowups: true`;
  - the access-list 409 also carries `followups`;
  - the frontend's access-list Save now asks the server first, so its hand-over dialog shows that count.
- **Changes from the plan:**
  - **Editing uses the create cascade.** Pipeline → person → client unlock in the same order, starting from the current choices. So a follow-up can move to another deal (F2 relaxed), and its person always owns the chosen deal (F11 holds). `PATCH /calendar/:id` takes `dealId` and `assigneeId` with the create checks (migration `20261223100510_followup_move_deal`). The old deal logs `followup_moved_away` and the new one `followup_moved_here`. Deals' owners never change from the calendar.
  - **No blue status colour.** The design tokens have no blue, so Follow-up uses the neutral "open" chip, like an assigned task.
  - Automatic moves and cancellations caused by an owner change still record the person who changed the owner as the actor, and are marked automatic.
- **Deal drawer (phase 2):** a **Follow-up** section under Remarks with **Create follow-up**. It opens in place and asks only for the title, the time and notes. The pipeline, client and person come from the deal, and the person is always the deal's owner: yourself for managers and staff (they only see their own deals), the deal's owner for the Owner. It's disabled on an unassigned deal. It's shown with Calendar + Create follow-ups + CRM, and uses the same `POST /calendar`.
- **Approved (final):** the creator or the Owner approves a completed follow-up. It ends there (no reopen), and the deal's History gets a `followup_approved` entry with its notes and outcome.
- **One active follow-up per deal:** active means follow_up, failed, request_cancelation or completed (waiting for approval). The unique index `calendar_events_one_active_followup` enforces it; create, moving onto another deal, and reopening a cancelled one return 409 `followup_active`. The calendar's client picker leaves out deals that have one. The deal drawer shows the active follow-up (open, with its steps) in place of **Create follow-up**; the button comes back once it's approved or cancelled.
- **Who completes and approves:** only the assignee completes (the creator and Owner can still mark it failed, cancel or reschedule). The creator or Owner approves, but never the assignee who completed it, so a follow-up someone made for themselves is approved by the Owner. The Owner may approve their own.

---

## Part 7: Companies and opportunities

AgencyOS's CRM held only **clients** (one person each), so it couldn't serve
agencies that sell to businesses. Part 7 adds a **Companies** directory and
**Companies pipelines**, whose cards are **opportunities**. Everything else
that works on a deal (assignment, transfer, history, remarks, follow-ups,
permissions, own-deal visibility) is reused unchanged.

- **Status:** built 28 Dec 2026. Backend tested (tsc, vitest, migration dry-run, read-only API checks); the screens still need a browser run-through (§7).
- **UI names:** the CRM menu is now **Pipeline** (labels only: the route `/crm` and the access keys `crm` / `crm.*` stay). Cards in a Companies pipeline are **Opportunities**; in a Clients pipeline, **Deals**.

### 1. Research: how other CRMs do it

| Platform | Company record | How a deal links to the customer |
|---|---|---|
| Salesforce | Business Account; B2C uses Person Accounts (one table, known integration pain) | Opportunity → Account; people through Contact Roles, one primary |
| HubSpot | Company, **deduplicated by domain** | Deal associated with companies and contacts; one primary |
| Pipedrive | Organization | A deal **must** link to a person or an organization |
| Zoho | Accounts | Account optional on deals is the official B2C setup |
| Frappe CRM | Organization | Deal → Organization + primary contact |
| Twenty | Company | Opportunity → Company + point of contact |

Taken from this: a **separate `companies` table** (not Salesforce-style mixing);
**every deal points at exactly one customer**, enforced by a check (Pipedrive);
**dedupe by website domain** plus email and phone, a same name only warns
(HubSpot); and room for **contacts** later (Frappe, Twenty, Salesforce).

### 2. Decisions (agreed 28 Dec 2026)

| # | Decision |
|---|---|
| B1 | Pipelines have a **type**: `client` (deals) or `company` (opportunities). There's no separate type choice: the create wizard's templates are **Sales**, **Clients** and **Opportunities**, and Opportunities makes a `company` pipeline. Can't change once the pipeline has deals. |
| B2 | In an Opportunities pipeline, Add only adds companies: Form, Existing import and Import data all work on companies and company imports. |
| B3 | One opportunity per company per pipeline (like one deal per client). |
| B4 | No amount or close date for now. |
| B5 | Duplicate companies are refused on website domain, email or phone. A matching name is only a warning on the form. |
| B6 | Deals move or copy only between pipelines of the same type. |
| B7 | Every company has one required **Contact person**, and its phone is that person's (**Contact phone**). Contacts are kept on the company, **not** in Clients: a company's contact person never goes into a Clients or Sales pipeline (decided 28 Dec 2026). Several contacts per company are not built. |

### 3. Data (migration `20261228060248_companies_opportunities`)

- **`companies`**: `id`, `tenant_id`, `name` (not blank), `website`, `email`, `phone`, `custom_details`, `created_by`, timestamps. `domain` is a generated column: the website lowercased without protocol, `www.`, port or path (`https://www.Acme.com/about` → `acme.com`). Unique per tenant, each only when present: domain, `lower(btrim(email))`, phone digits. RLS by tenant; granted to `infynix_tenant`.
- **`crm_pipelines.kind`**: `client` (default) or `company`; unique key `(tenant_id, id, kind)` for deals to reference.
- **`crm_deals`**: `kind` (default `client`), `client_id` now nullable, new `company_id` (cascade on company delete).
  - Composite FK `(tenant_id, pipeline_id, kind)` → pipelines: a deal always matches its pipeline's type, and a pipeline's type can't change while it has deals.
  - Check `crm_deals_subject`: client deals carry only `client_id`, company deals only `company_id`.
  - Partial unique keys: one deal per client per pipeline (`kind='client'`), one opportunity per company per pipeline (`kind='company'`).
- **History:** new action `company_edited`, logged by trigger `crm_deal_log_company` on every opportunity of the edited company (same shape as `client_edited`, plus `website` and `contactName`).
- **Contact person** (migration `20261228102855_company_contact`): `companies.contact_name`, required (not null, check `companies_contact_name_not_blank`). A database that already had companies gets "Not set" for them. `phone` stays the column name; the UI calls it **Contact phone**. Required on the company form, the Add opportunity form (for a new company; picking one already on file needs none) and every import row (a row without it is invalid). Searched by the Companies list, the board search and the search dialog; shown in the Companies table's **Contact** column (name, phone under it), the company drawer and the opportunity drawer.
- **Access catalogue:** menu `companies` and actions `companies.add`, `companies.delete` (edit and delete), `companies.select`; backfilled to manager and staff roles. The `crm` menu's label is now "Pipeline".

- **Company imports** (migration `20261228063524_company_imports`, built 28 Dec 2026): `company_imports` (same shape as `client_imports`, at most 500 rows) and `companies.import_id` (FK on `(tenant_id, import_id)`, `ON DELETE SET NULL ("import_id")`). New action `companies.import` "Import companies", backfilled to manager and staff. A row needs only a name; a bad website or email makes it invalid; a website domain, email or phone already on file (or earlier in the file) makes it a duplicate, which isn't created again but can still go into the pipeline.

### 4. API

| Method | Path | Notes |
|---|---|---|
| GET | `/companies?page&q` | Paged list; search on name, website, email, phone |
| GET | `/companies/similar?name&excludeId` | Same-name warning for the form |
| GET | `/companies/:id` | |
| POST | `/companies` | 409 with "A company with this website already exists: Acme." on a duplicate |
| PATCH | `/companies/:id` | `''` clears a field |
| DELETE | `/companies/:id`, `/companies` (bulk `ids`) | Opportunities go with it; import counts follow |
| GET | `/companies?importId=` · `/companies/ids?importId=` | One import's companies (filter, select by import) |
| POST | `/companies/import` | One chunk `{ importId, companies[] }` → `created`, `skipped`, `duplicates`, `existingCompanyIds` |
| POST/GET/PATCH/DELETE | `/company-imports` (+ `/search`, `/:id`, `/:id/companies?limit=`) | Same as `/client-imports` |

CRM changes:

- `POST/PATCH /crm/pipelines` take `kind`. Changing it on a pipeline with deals → 409 `pipeline_has_deals`.
- `POST /crm/deals` in a Companies pipeline takes `companyId` or new-company fields (`name`, `website`, `email`, `phone`, `customDetails`); a duplicate company is reused (`existingClient: true`).
- `POST /crm/deals/bulk` takes `companyIds` (origin `companies`) for Companies pipelines.
- A subject or target pipeline of the wrong type → 400 `pipeline_kind_mismatch` (add, move, copy).
- Board, card and search responses carry `kind`, `clientId`, `companyId`, `website`; `name`/`email`/`phone`/`customDetails` come from the client or the company.

### 5. Code map

- **Backend:** `src/companies/` (repository, service with duplicate check, `CompanyPolicy`, controller, DTOs, spec); `crm.repository.ts` (`pipelineKinds`, `findDealBySubject`, `addExistingSubjects`, `dealCardForSubject`, joins on clients and companies); `crm.service.ts` (`resolveCompany`, kind checks); `crm-transfer.*` (same-type rule); `calendar.repository.ts` (follow-up deal names from client or company).
- **Frontend:** `lib/companies.ts`; `companies/` (`CompaniesPage`, `CompanyFields`, `AddCompanyDialog`, `CompanyDetailsDrawer`); route `/companies` (`page`, `q`, `importId`); Sidebar entry.
  - Imports reuse the Clients screens through an `ImportSubject` (`lib/imports.ts`: `CLIENT_IMPORTS`, `COMPANY_IMPORTS`, `importSubject(kind)`): `ClientImportModal`, `ClientImportsPanel`, `ClientImportCard`, `ImportsList`, `ClientSelectionMenu` and the Pipeline page's `AddFromImportsDrawer` take a `subject`. The shared page controls (tabs, Add menu, import filter) are in `clients/components/DirectoryTools.tsx`. `useAddToPipeline` takes `kind` so company ids go as `companyIds`. CRM: Opportunities template (`crm/templates.ts`, sets `kind`) in `AddPipelineDrawer`, type label in pipeline lists, `AddDealDialog` opportunity form, company panel in `DealDetailsDrawer`, `dealNoun`/`subjectNoun` labels, same-type filter in `DealTransferDrawer` and `ClientCrmModal` (with `kind`), `company_edited` in `DealHistory`.

### 6. Not built (see crm-todo.md)

Several contacts per company, amount and close date, and changing a pipeline's type from Manage pipelines (the API supports it while the pipeline is empty).

### 7. Manual run-through

- [ ] Create a pipeline from the Opportunities template; Add offers only the opportunity form.
- [ ] Add an opportunity with a website that matches an existing company: the company is reused.
- [ ] Companies page: add, edit, delete, search, select → Pipeline (only Opportunities pipelines offered), on desktop and mobile.
- [ ] Companies › Imports: import a spreadsheet (website column mapped), View rows filters the list, rename, Move to pipeline, delete. A row with a known website is counted as already in Companies.
- [ ] Opportunities pipeline › Add opportunity › Existing import and Import data add companies as opportunities.
- [ ] Opportunity: move stages, remarks, schedule a follow-up, History shows `company_edited` after editing the company.
- [ ] Transfer from a Companies pipeline offers only Companies pipelines.
- [ ] Staff without `companies.*` actions don't see Add, Delete or selection.
