# Payments plan

Payment rules on pipelines, and a payments ledger on deals. This covers the
**Payment actions** card in Pipeline › Actions (today a placeholder in
`frontend/src/crm/components/CrmActions.tsx`) and the **Payments** menu (key
`payments`, renamed from `payments-budget` on 28 Dec 2026; today an empty page).

- **Status:** built 28 Dec 2026 (migrations `20261228115641_payments` and `20261228121406_payments_grants_need_menu`, applied). As-built notes in §11.
- **Based on:** the reference project `rishebs suite` (`suite-backend/payments`, `suite-backend/crm`, `suite-frontend/src/modules/{payments,crm}`, and its `crmpaymentarchitecture.md`). That project has a single company and a single database. Ours is multi-tenant (RLS), so everything below carries `tenant_id`.
- **Related:** [pipeline-module.md](pipeline-module.md), [pipeline-todo.md](pipeline-todo.md) §1 (Payment actions, Razorpay), [pipeline-qualification-plan.md](pipeline-qualification-plan.md), [access-model.md](access-model.md), [performance.md](performance.md)

---

## 1. What the reference does

| Part | Reference behaviour |
|---|---|
| **Rule** (`RecurringPaymentSchedule`) | One active rule per pipeline (partial unique index); a new one cancels the old. Amount, title (`payment_for`), method (UPI, Bank transfer, Cash, Card, Net banking, Any), `cycle_period_days` 1–365, `cycle_count` 1–60 (1 = one-time), start date, optional due date. |
| **Payment** (ledger) | Contact, deal, amount, title, method, invoice no., remarks, recorded by, date. |
| **On a deal** | With a rule, a locked card (amount, method, "2/6 paid", next due) and only an invoice field; the free-form form is hidden. A Ledger tab; the sum of payments is the deal's value. |
| **Server checks** | A payment must match the rule's amount, title and method. Invoice required. Refused when all cycles are paid, before the next due date, or when a one-time rule is already paid. |
| **Status** | Pending (purple ₹), Due (red ₹), Paid (green ₹) on the kanban card. Stored on the contact, recalculated only when a payment or rule is saved. |
| **Payments page** | Logs (table, filters by pipeline, method and recorder; drawers per contact, pipeline, invoice, date and person, with exact totals) and Rules (list, create a rule for a pipeline). |

**Source of truth:** the ledger rows. Each copies the amount, title and method when recorded. The status is a derived value.

## 2. What we do differently

| # | Reference problem | Our answer |
|---|---|---|
| 1 | Status stored on the contact: one person in two pipelines clobbers it, and it mixes payment state into Lead/Prospect | Status belongs to the **deal**, and is **computed when read**, never stored |
| 2 | Status updates only when someone saves something, so due dates pass unnoticed | Computed in the board query from the rule, the payments and "today" in the company timezone: always current, and no background job |
| 3 | Payments matched to the rule by title text, so a rename breaks it | Payments carry `rule_id` |
| 4 | Next due date counted from the last payment's date by the server, but from the schedule by the badge | One schedule: due date of cycle *n* = anchor + (*n* − 1) × cycle days. Same everywhere. |
| 5 | "Already paid?" by counting rows, which races | Unique `(rule_id, deal_id, cycle_no)` |
| 6 | Editing a rule rewrites amounts of cycles already paid | Rule terms are fixed once payments exist: the edit archives the rule and starts a new one |
| 7 | Payments can be deleted | Never deleted or edited; **voided** with a reason (permission) |
| 8 | Creating a rule logs a row on every deal | No per-deal rows; the rule is visible on each deal, and logged once |
| 9 | Unused columns (`completed_cycles`, `next_due_date`, contact rules) | Not copied |
| 10 | Clients pipelines only | All pipelines, including Opportunities (decided) |
| 11 | No tenants; dates in the server timezone | `tenant_id`, RLS, composite FKs; dates in the company timezone (`report_settings.timezone`, as Calendar uses) |

## 3. Decisions (28 Dec 2026)

| # | Decision |
|---|---|
| P1 | One **active** payment rule per pipeline, set in the **Payment actions** card. A rule is **one-time** (1 cycle) or **recurring** (2–60 cycles, every 1–365 days). |
| P2 | **Schedule anchor, set by the rule's type** (changed 29 Dec 2026; it was a choice before). **Recurring:** one cycle from the start date, every N days, the same dates for every deal, including deals already in the pipeline (the `pipeline` anchor). **One-time:** due on the start date for deals already in the pipeline, and on the joining day for deals that join later, i.e. the later of the two (the `deal_joined` anchor). The drawer doesn't ask; the server sets `anchor` from `cycle_count`. |
| P3 | Works in **all pipelines**: Sales, Clients and Opportunities. |
| P4 | With **no rule**, a free-form payment form stays on the deal (amount, title, method, reference, remarks). With a rule, only the locked rule card shows. |
| P5 | **Reference / invoice no.** is optional free text for now. Auto-numbering with the document prefix (`INF-0001`) comes with invoices later. |
| P6 | **Paying early is allowed.** Any unpaid cycle can be recorded before it's due; it counts for that cycle. The schedule doesn't move. |
| P7 | Payments are never deleted or edited. A **Void payments** action (Owner always, Manager by default, Staff off) voids one, with a reason, and it stays in the ledger struck through. |
| P8 | Payment status is per deal and computed when read: **Paid**, **Pending** or **Due** (§5). It isn't stored and needs no background job. |
| P9 | Amounts are Indian rupees, `numeric(12,2)`. |

## 4. Data

**`payment_rules`** (RLS by tenant; granted to `infynix_tenant`):

| Column | Notes |
|---|---|
| `id`, `tenant_id` | Unique `(tenant_id, id)` |
| `pipeline_id` | FK `(tenant_id, pipeline_id)` → `crm_pipelines`, cascade |
| `title` | Not blank, at most 120 characters ("Retainer", "Setup fee") |
| `amount` | `numeric(12,2)` > 0 |
| `method` | `any`, `upi`, `bank_transfer`, `cash`, `card`, `net_banking` |
| `cycle_count` | 1–60; 1 = one-time |
| `cycle_days` | 1–365; ignored when `cycle_count = 1` |
| `anchor` | `pipeline` (recurring) or `deal_joined` (one-time), set by the server from the type (P2) |
| `start_date` | date; recurring: when the cycle starts; one-time: the earliest due date |
| `status` | `active` or `archived` |
| `remarks`, `created_by`, `created_at`, `archived_at`, `archived_by` | |

- Partial unique index `(tenant_id, pipeline_id) where status = 'active'`.
- **Editing (changed 29 Dec 2026):** a saved rule is read-only. Only what it's for (title) and the remarks can be edited, through the pen in Payment actions. Amount, method, cycles, days and the start date can't change: the server answers 409, and the way to change them is to end the rule and add a new one. **End rule** (archives it; called End in the UI, `removed` in the log, `archived` in the table) is in a Danger zone card in the drawer, not the footer. Payments › Rules filters In use / Ended.
- **Removing a rule** archives it. Its payments stay.

**`payments`** (the ledger; RLS by tenant):

| Column | Notes |
|---|---|
| `id`, `tenant_id` | |
| `deal_id` | FK `(tenant_id, deal_id)` → `crm_deals`, `ON DELETE SET NULL ("deal_id")`: the ledger outlives a deleted deal |
| `client_id` / `company_id` | The deal's subject, copied, so payments can still be listed per client or company (check: exactly one) |
| `pipeline_id` | Copied, for filters; `ON DELETE SET NULL` |
| `rule_id`, `cycle_no` | Set for rule payments; null for free-form ones. Unique `(rule_id, deal_id, cycle_no) where voided_at is null` |
| `title`, `amount`, `method` | Copied from the rule, or typed in for free-form payments (method can't be `any`) |
| `reference` | Optional, at most 100 characters (P5) |
| `paid_on` | date (defaults to today in the company timezone; can be set back) |
| `remarks` | |
| `recorded_by`, `created_at` | |
| `voided_at`, `voided_by`, `void_reason` | P7; the reason is required |

Indexes: `(tenant_id, deal_id)`, `(tenant_id, pipeline_id, paid_on desc)`, `(tenant_id, recorded_by)`.

**History** (`crm_deal_logs`, Part 5): new actions `payment_recorded` and `payment_voided` (with amount, title, cycle and reason), written by the API in the same statement as the payment.

**Access items:**

| Key | Name | Parent | Manager | Staff |
|---|---|---|---|---|
| `crm.payment_rules` | Payment actions (set rules) | `crm` | ✓ | |
| `payments` | Payments (menu; exists) | | ✓ | ✓ |
| `payments.record` | Record payments | `payments` | ✓ | ✓ |
| `payments.void` | Void payments | `payments` | ✓ | |

**Visibility:** Managers and Staff see payments only on deals they own (pipeline-module Part 2's deal visibility). The Owner sees all.

## 5. Status (computed)

For a deal in a pipeline with an active rule, in the company timezone:

- **Anchor:** `start_date` (pipeline), or `greatest(start_date, the date the deal entered the pipeline)` (deal joined).
- **Due date of cycle *n*:** anchor + (*n* − 1) × `cycle_days`.
- **Paid cycles:** the number of non-voided payments on this rule for this deal.
- **Due cycles:** cycles whose due date ≤ today, at most `cycle_count`.

| Status | When |
|---|---|
| **Paid** | Every cycle paid, or paid cycles ≥ due cycles (nothing owed today) and the next due date isn't within the reminder window |
| **Pending** | Nothing owed today, but the next unpaid cycle is due within 7 days (window to confirm) |
| **Due** | Paid cycles < due cycles (something is overdue) |

No rule, or no payments expected yet with nothing due: no badge.

Worked out in one `lateral` subquery in the board query, from the rule and a count of the deal's payments. It adds no round trip (performance.md).

## 6. API

All routes are under `/api/v1`, with RLS and `@Can` policies.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/crm/pipelines/:id/payment-rule` | Pipeline users | The active rule, or null |
| PUT | `/crm/pipelines/:id/payment-rule` | `crm.payment_rules` | Create or change (archives and replaces when payments exist) |
| DELETE | `/crm/pipelines/:id/payment-rule` | `crm.payment_rules` | Archive |
| GET | `/payments?dealId&pipelineId&recordedBy&method&q&date&page` | `payments` | Paged ledger, with `totalAmount` over the filtered set |
| GET | `/crm/deals/:id/payments` | Who sees the deal | The deal's ledger, its rule, cycles paid, next due date |
| POST | `/crm/deals/:id/payments` | `payments.record` | `{ cycleNo? , reference?, paidOn?, remarks? }` for a rule payment, or `{ title, amount, method, … }` free-form. 409 `cycle_paid`, 400 `rule_payment_fields`. |
| POST | `/payments/:id/void` | `payments.void` | `{ reason }` |
| GET | `/payments/rules?status` | `payments` | Every pipeline's rule (the Rules tab) |

Board, card and deal responses gain `paymentStatus` (`paid` / `pending` / `due` / null).

## 7. Frontend

- **Payment actions card** → a drawer for the current pipeline:
  - one-time or recurring switch;
  - amount, method, title;
  - cycle days and cycles (recurring);
  - start date (**Cycle starts** for recurring, **Due from** for one-time); the anchor follows from the type (P2);
  - remarks;
  - the total (amount × cycles) and the first few due dates as a preview;
  - Archive rule.
- **Deal drawer:** a **Payments** tab.
  - **With a rule:** a locked card (title, amount, method, "2 of 6 paid", next due date) and a cycle list. Each unpaid cycle has **Record**, with an optional reference and date.
  - **No rule:** the free-form form.
  - **Ledger:** voided payments struck through, a Void action, and the total received.
- **Kanban card:** a ₹ badge in the owner line, **Paid** (green), **Due soon** (neutral; the palette has no amber) or **Due** (red), next to the follow-up indicator.
- **Payments page** (`/payments`): tabs **Ledger** and **Rules**.
  - **Ledger:** table on desktop, cards on mobile. Columns: Date, Client/company, Deal's pipeline, Title, Amount, Method, Reference, Recorded by.
  - **Filters:** pipeline, method, recorded by, date. A search dialog, and an exact total for the filtered set.
  - **Rules:** one card per pipeline rule.
- **History:** `payment_recorded` and `payment_voided` lines in `DealHistory`.

## 8. Not in this plan

- **Razorpay** (pipeline-todo §1): payment links and webhooks that create the same `payments` rows. Blocked by the keys.
- Invoices and auto-numbered receipts (P5).
- Budgets and outgoings (the old "Budget" half of the menu).
- Reminders before a due date (there are no notifications yet).
- Partial payments of a cycle.

## 9. Build order

1. **Migration:** both tables, the access items with backfill for Manager and Staff, and the history actions. Dry-run it in a rolled-back transaction, then `pnpm db:migrate`.
2. **Backend:**
   - a `src/payments/` module (rules, ledger, void);
   - the status `lateral` in the board, card and deal queries;
   - specs for: the schedule with both anchors, early payment, cycle uniqueness, the archive on edit, void, and visibility.
3. **Frontend:** the Payment actions drawer, the deal drawer's Payments tab, the card badge, the Payments page, and history lines.
4. **Docs:** turn this into `payments-module.md` and link it from pipeline-module.md.

## 10. Verification

- **Migration dry-run:**
  - a second active rule on a pipeline is refused;
  - the same cycle twice is refused (a voided one doesn't count);
  - a payment for a deal in another tenant is refused (composite FK);
  - deleting a deal keeps its payments.
- **Specs:** due dates for both anchors, the Paid/Pending/Due boundaries (today = due date, the 7-day window), early payment, editing a rule with payments (archive and replace).
- **Read-only API checks** as Owner, Manager and Staff. Writes only in rolled-back transactions on the shared database.
- **In the browser** (the user):
  - Create a recurring rule with each anchor.
  - Record, then void, a payment.
  - Watch a card turn Due after its due date (set the start date back to test).
  - Check the ledger filters and totals.

## 11. As built (28 Dec 2026)

**Backend:**
- `src/payments/`: module, policy, repository, service and controller, with the routes in §6 plus:
  - `GET /payments/:id`: one payment, for the ledger's drawer (same visibility as the list; 404 otherwise).
  - `GET /payments/pipelines?q=` and `GET /payments/recorders?q=`: the filter lists, searched by name on the server, at most 50. Pipelines come from Payments itself, so the filter works without the Pipeline menu.
- **Status:** `paymentStatusSql()` in `src/crm/crm.repository.ts`, on the board, the card and the deal. Pending means within `PAYMENT_PENDING_DAYS` (7).
- **Anchor:** `ruleAnchor(cycleCount)` in `payments.service.ts`; the save DTO has no `anchor`.
- **Moving a deal:** it leaves the old pipeline's rule and comes under the new pipeline's (its joining date resets), as with the assignment rules. The `moved` history entry records both: `paymentRuleFrom` (title, cycles, how many were paid) and `paymentRuleTo`, written by `crm_deal_log_change` (migration `20261229070636_deal_move_payment_rule`). Payments already recorded stay in the ledger and the history; overdue entries are worked out from the current pipeline's rules only. Added 29 Dec 2026.
- **Overdue in deal history:** a payment not paid by its due date shows in the deal's History (All and Payments) as a red "went overdue" entry dated to its due date. It is not stored: `CrmRepository.dealHistory` works it out in the same query from the pipeline's rules (in use, and ended ones up to the day they ended), the deal's due dates and its live payments (`payment_overdue`, stable id hashed from rule and cycle). A void brings the entry back; a payment on or before the due date means there is none. Added 29 Dec 2026.
- **Rule history:** `payment_rule_logs` (migration `20261229051153_payment_rule_logs`), written by the service in the save's transaction: `created` (terms), `edited` (title or remarks; nothing logged when a save changes nothing), `removed` (terms; shown as "ended", with **Download (Excel)**: `GET /payments/rules/:ruleId/payments` (policy `rules`) returns the rule and every payment under it incl. voided ones, with who recorded and voided them, as far as the person may see; the browser builds the .xlsx with SheetJS (`downloadRulePayments` in `lib/payments.ts`): a Payments sheet with ₹ numbers, real dates and a total row, and a Rule sheet with the terms. No file work on the server. Replaced the earlier CSV on 29 Dec 2026). `replaced` stays allowed in the table but is no longer written, as terms can't change. Append-only for the tenant role; tenant-scoped pipeline key. `GET /crm/pipelines/:id/payment-rule/history?cursor=`, 30 a page. The Payment actions drawer has **Rules** and **History** tabs in its header.
- **Cycle pages:** `GET /crm/deals/:id/payments?cyclePage=` returns 6 cycles a page (`CYCLE_PAGE_SIZE`) with `cyclePage`, `cyclePages` and `paidCount`; without a page, the one holding the first unpaid cycle (the last when all are paid). Record payment shows the shared `Pagination` inside its card.
- **Deal joining date:** `crm_deals.pipeline_joined_at`. It's set on insert and reset by the `crm_deals_pipeline_joined` trigger when a deal moves pipeline. It was backfilled from each deal's last `moved` log, otherwise its `created_at`.
- **Database guards:**
  - The `payments_guard` trigger: a payment is never edited, is voided once, and its links can only be cleared.
  - The `payments_log` trigger: writes `payment_recorded` and `payment_voided` to the deal's history.
  - The tenant role has no DELETE on either table.
- **Cascades:** deleting a pipeline deletes its rules; the payments keep their copied title, amount and cycle, with `rule_id` cleared.
- **Recording:** a cycle is recorded by number; the default is the first unpaid cycle, and any unpaid cycle can be paid early. Under a rule that takes any method, the method is asked for when recording.
- **Permissions:** `crm.payment_rules` (Manager), `payments.record` (Manager and Staff) and `payments.void` (Manager). Defaults are in `DEFAULT_ROLE_ACTIONS`. The second migration removed grants given to roles without the parent menu.
- **Tests:** specs in `payments.service.spec.ts`. The SQL was checked against the database in a rolled-back transaction: status transitions, void, visibility and the board.

**Frontend:**
- `lib/payments.ts`.
- `crm/components/PaymentRuleDrawer.tsx`: the Payment actions card.
- `crm/components/DealPayments.tsx`: **Record payment**, in the deal drawer's Details tab. A card under Remarks holds **+ Schedule follow-up** and **+ Record payment** side by side; each opens its form in that card (also from **More +**). The payment form shows the rule on one line, the cycles and the first unpaid cycle's form, or a hand-typed form when there's no rule.
- After recording, the drawer opens History filtered to Payments.
- Payments live in the deal's **History**. The filter beside More shows All activity, Payments or Updates (remarks), filtered on the server: `GET /crm/deals/:id/history?filter=payments|updates`.
- **Void payment** sits under each recorded payment there.
- The drawer's More menu also has Move to pipeline, Add to pipeline, Schedule follow-up and Add update (opens the remarks editor). Its footer is Close, then Delete.
- The ₹ mark on `KanbanCard`.
- Payment lines in `DealHistory`.
- `payments/pages/PaymentsPage.tsx`, laid out like Clients and Companies:
  - Header: Ledger / Rules tabs on the left; on the right, for the ledger, three icon buttons:
    - **Search** (`SearchPaymentsDialog`): by name, what it was for, or reference; a result opens the payment.
    - **Date** (`PaymentDateMenu`): a month calendar; picking a day shows that day's payments (`from` = `to`), and the button shows the date. Today and Any date at the bottom.
    - **Filter** (`PaymentFilterMenu`): Pipeline, Recorded by and Method as pickers that expand in place, one at a time; the first two search on the server and scroll inside. Clear filters leaves the date alone.
  - One panel: a table on tablet and up, cards on phones; voided payments struck through. The loader shows while new rows load.
  - The footer's left chip is the total received (Total revenue, or Filtered total), from the shared `Pagination`'s `summary` slot.
  - **View** opens `PaymentDetailsDrawer` (payment, from, recorded; Void payment with that permission).
  - Rules tab: a filter button in the header (All rules; Status: In use, Ended; Type: Recurring, One-time), filtered on the server (`GET /payments/rules?status=all|active|archived|recurring|one_time`, default all; in use first); a `card-3d` stat card per rule (received as the headline) (grid from tablets up). A card opens `payments/components/RuleDetailsDrawer.tsx`: **Overview** (the rule's terms; Records: payments, received, set by/on; a fixed footer with Download (Excel); **End rule** card while in use; "ended on … by …" once ended) and **History** (this rule's entries: `GET /payments/rules/:ruleId/history`, policy `use`). `archivedByName` is on every rule.
  - Empty states: `PaymentsEmpty`, a drawing with one heading and one sentence.

