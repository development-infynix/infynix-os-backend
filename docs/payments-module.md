# Payments module

Payment rules on pipelines and a payments ledger on deals: the **Payment
actions** card in Pipeline › Actions, **Record payment** in the deal drawer,
the payment status on kanban cards, payment entries in deal history, and the
**Payments** menu (key `payments`, renamed from `payments-budget` on 28 Dec
2026) with its Ledger and Rules.

- **Status:** built 28–29 Dec 2026. Backend tested (tsc, vitest, migration dry-runs, read-only API checks); the screens still need a browser run-through (§9). Open work is in §10.
- **Backend:** NestJS · Drizzle ORM · PostgreSQL (Neon), `src/payments/`
- **Frontend:** React 19 · TanStack Router/Query · Tailwind 4, `src/payments/`, `src/lib/payments.ts`, payment parts of `src/crm/components/`
- **Migrations** (all applied):
  - `drizzle/20261228115641_payments` (tables, triggers, access items, deal joining date);
  - `drizzle/20261228121406_payments_grants_need_menu` (grants only with the parent menu);
  - `drizzle/20261229051153_payment_rule_logs` (rule history);
  - `drizzle/20261229070636_deal_move_payment_rule` (a move's history entry names the rules left and joined).
- **Based on:** the reference project `rishebs suite` (`suite-backend/payments`, `suite-backend/crm`), adapted to multi-tenancy (Appendix).
- **Related:** [pipeline-module.md](pipeline-module.md), [pipeline-todo.md](pipeline-todo.md), [access-model.md](access-model.md), [role-permissions.md](role-permissions.md), [performance.md](performance.md)

---

## 1. The model in one paragraph

A pipeline can have one **payment rule** in use: what it's for, an amount, a
method, and either **one-time** or **recurring** (every N days, M times) from a
start date. Every deal in the pipeline is under it. Payments are recorded on a
deal, against a cycle of the rule or, with no rule, typed in by hand. The
**ledger** (`payments`) is the source of truth: a payment copies the rule's
title, amount and method when recorded and is never edited or deleted, only
voided with a reason. A deal's **status** (Paid, Due soon, Due) is worked out
when read, from the rule, its payments and today's date in the company
timezone; nothing is stored and nothing runs in the background. A saved rule's
terms are locked: to change them, end the rule and add a new one.

## 2. Decisions

| # | Decision |
|---|---|
| P1 | One rule **in use** per pipeline, set in the **Payment actions** card. A rule is **one-time** (1 cycle) or **recurring** (2–60 cycles, every 1–365 days). |
| P2 | **Due dates follow from the type** (changed 29 Dec 2026; it was a choice before). **Recurring:** one cycle from the start date, the same dates for every deal, including deals already in the pipeline (`pipeline` anchor). **One-time:** due on the later of the start date and the day the deal joined the pipeline (`deal_joined` anchor). The drawer doesn't ask; the server sets `anchor` from `cycle_count` (`ruleAnchor`). |
| P3 | Works in **all pipelines**: Sales, Clients and Opportunities. |
| P4 | With **no rule**, a free-form payment form is offered on the deal (title, amount, method, reference, remarks). With a rule, only the rule's cycles. |
| P5 | **Reference / invoice no.** is optional free text. Auto-numbering (`INF-0001`) comes with invoices (§10). |
| P6 | **Paying early is allowed.** Any unpaid cycle can be recorded before it's due; the schedule doesn't move. |
| P7 | Payments are never deleted or edited. **Void payments** (Owner always, Manager by default, Staff off) voids one with a reason; it stays in the ledger struck through. |
| P8 | Payment status is per deal and computed when read (§4). |
| P9 | Amounts are Indian rupees, `numeric(12,2)`. |
| P10 | A saved rule is **read-only** (29 Dec 2026). Only what it's for and the remarks can be edited; any other change gets 409. **End rule** archives it; payments stay. |
| P11 | **Moving a deal** to another pipeline leaves the old pipeline's rule and puts it under the new one's (its joining date resets), like the assignment rules. Adding it to another pipeline makes a new deal under that pipeline's rule. |

## 3. Data model

### `payment_rules` (RLS by tenant)

| Column | Notes |
|---|---|
| `id`, `tenant_id` | Unique `(tenant_id, id)` |
| `pipeline_id` | FK `(tenant_id, pipeline_id)` → `crm_pipelines`, cascade |
| `title` | Not blank, at most 120 characters |
| `amount` | `numeric(12,2)` > 0 |
| `method` | `any`, `upi`, `bank_transfer`, `cash`, `card`, `net_banking` |
| `cycle_count` | 1–60; 1 = one-time |
| `cycle_days` | 1–365; ignored when one-time |
| `anchor` | `pipeline` or `deal_joined`, set from the type (P2) |
| `start_date` | Recurring: when the cycle starts. One-time: the earliest due date |
| `status` | `active` (in use) or `archived` (ended) |
| `remarks`, `created_by`, `created_at`, `archived_at`, `archived_by` | |

Partial unique index `(tenant_id, pipeline_id) where status = 'active'`.

### `payments` (the ledger; RLS by tenant)

| Column | Notes |
|---|---|
| `id`, `tenant_id` | |
| `deal_id` | FK → `crm_deals`, `ON DELETE SET NULL ("deal_id")`: the ledger outlives a deleted deal |
| `client_id` / `company_id` | The deal's subject, copied (exactly one) |
| `pipeline_id` | Copied, for filters; `ON DELETE SET NULL` |
| `rule_id`, `cycle_no` | Set for rule payments; null for free-form. Unique `(rule_id, deal_id, cycle_no) where voided_at is null` |
| `title`, `amount`, `method` | Copied from the rule, or typed in (method can't be `any`) |
| `reference` | Optional, at most 100 characters (P5) |
| `paid_on` | Date; defaults to today in the company timezone, can be set back |
| `remarks`, `recorded_by`, `created_at` | |
| `voided_at`, `voided_by`, `void_reason` | P7; the reason is required |

Indexes: `(tenant_id, deal_id)`, `(tenant_id, pipeline_id, paid_on)`, `(tenant_id, paid_on, created_at)`, `(tenant_id, recorded_by)`.

### `payment_rule_logs` (rule history; append-only for the tenant role)

`pipeline_id` (tenant-scoped FK, cascade), `rule_id`, `action`
(`created` with the terms, `edited` with the title/remarks changes, `removed`
with the terms, shown as "ended"; `replaced` is allowed but no longer
written), `actor_id`, `actor_name`, `details`, `created_at`. Written by the
service in the save's transaction; nothing is logged when a save changes
nothing.

### `crm_deals.pipeline_joined_at`

When the deal entered its pipeline: set on insert, reset by the
`crm_deals_pipeline_joined` trigger on a move. One-time rules count from it.

### Access items

| Key | Name | Parent | Manager | Staff |
|---|---|---|---|---|
| `crm.payment_rules` | Payment actions (set rules) | `crm` | ✓ | |
| `payments` | Payments (menu) | | ✓ | ✓ |
| `payments.record` | Record payments | `payments` | ✓ | ✓ |
| `payments.void` | Void payments | `payments` | ✓ | |

Defaults are in `DEFAULT_ROLE_ACTIONS`. Policies in `payment.policy.ts`:
`rules` (crm + crm.payment_rules), `use` (payments), `pipeline` (crm),
`record`, `void`.

**Visibility:** Managers and Staff see payments only on deals they own (pipeline-module Part 2). The Owner sees all.

## 4. Due dates and status

In the company timezone (`report_settings.timezone`, as Calendar uses):

- **Anchor:** `start_date` (recurring), or `greatest(start_date, joining date)` (one-time).
- **Due date of cycle *n*:** anchor + (*n* − 1) × `cycle_days`.
- **The first unpaid cycle:** the lowest cycle with no live payment.

| Status | When |
|---|---|
| **Due** (red) | The first unpaid cycle's due date is today or earlier |
| **Due soon** (`pending`, neutral) | It's due within 7 days (`PAYMENT_PENDING_DAYS`) |
| **Paid** (green) | Every cycle is paid, or at least one is and the next isn't close |

No rule, or nothing paid and nothing close: no mark. Worked out by
`paymentStatusSql()` (`src/crm/crm.repository.ts`), one subquery inside the
board, card and deal queries, with no extra round trip.

## 5. API

All under `/api/v1`, with RLS and `@Can` policies.

| Method | Path | Policy | Notes |
|---|---|---|---|
| GET | `/crm/pipelines/:id/payment-rule` | pipeline | The rule in use, or null |
| PUT | `/crm/pipelines/:id/payment-rule` | rules | Create; on a saved rule only title and remarks (409 otherwise) |
| DELETE | `/crm/pipelines/:id/payment-rule` | rules | End (archive) |
| GET | `/crm/pipelines/:id/payment-rule/history?cursor=` | rules | Rule history, 30 a page |
| GET | `/crm/deals/:id/payments?cyclePage=` | who sees the deal | The deal's rule, 6 cycles a page (`cyclePage`, `cyclePages`, `paidCount`); without a page, the one holding the first unpaid cycle |
| POST | `/crm/deals/:id/payments` | record | `{ cycleNo?, reference?, paidOn?, remarks?, method? }` under a rule, or `{ title, amount, method, … }` free-form. 409 when the cycle is paid |
| GET | `/payments?pipelineId&recordedBy&method&q&from&to&page` | use | Paged ledger with `total` and `totalAmount` for the filtered set |
| GET | `/payments/:id` | use | One payment (404 when not visible) |
| POST | `/payments/:id/void` | void | `{ reason }` |
| GET | `/payments/pipelines?q=`, `/payments/recorders?q=` | use | Filter lists, searched on the server, at most 50 |
| GET | `/payments/rules?status=all\|active\|archived\|recurring\|one_time` | use | Every pipeline's rules with payment count and received; in use first |
| GET | `/payments/rules/:ruleId/history?cursor=` | use | One rule's history |
| GET | `/payments/rules/:ruleId/payments` | rules | The rule and every payment under it (voided too), for the Excel download |
| GET | `/crm/deals/:id/history?filter=payments\|updates` | who sees the deal | Deal history (§7) |

Board, card and deal responses carry `paymentStatus` (`paid` / `pending` / `due` / null).

## 6. Frontend

- **Payment actions** (`crm/components/PaymentRuleDrawer.tsx`), from Pipeline › Actions. Tabs **Rules** and **History** (`PaymentRuleHistory.tsx`).
  - New rule: what it's for with a **Type** select beside it (One-time by default), amount, method, cycle days and count (recurring), the start date (**Cycle starts** or **Due from**), remarks, and a summary of the due dates.
  - Saved rule: read-only; a pen unlocks what it's for and the remarks. An **End rule** card (Danger zone).
  - History: created, edited and ended entries; an ended entry offers **Download (Excel)**.
- **Deal drawer** (`DealDetailsDrawer.tsx`): under Remarks, a card with **+ Schedule follow-up** and **+ Record payment** side by side (also in **More +**). Record payment (`DealPayments.tsx`) shows the rule on one line, "X of N paid · ₹ received", the cycles 6 a page, and the first unpaid cycle's form; with no rule, a free-form form. After recording, History opens filtered to Payments.
- **Deal history** (`DealHistory.tsx`): see §7. A filter beside More: All activity, Payments, Updates.
- **Kanban card** (`KanbanCard.tsx`): the ₹ mark at the bottom left; with a follow-up too, the two take turns in that spot every 3 seconds.
- **Payments page** (`payments/pages/PaymentsPage.tsx`), laid out like Clients; the last tab is remembered in the browser.
  - **Ledger:** Search (`SearchPaymentsDialog`), a date picker (`PaymentDateMenu`, one day), Filter (`PaymentFilterMenu`: Pipeline, Recorded by, Method). Table on tablets up, cards on phones; voided ones struck through. The footer chip is the total (Total revenue, or Filtered total). **View** opens `PaymentDetailsDrawer` (with Void).
  - **Rules:** a filter button (`RuleFilterMenu`: All; In use, Ended; Recurring, One-time) and a grid of `card-3d` stat cards (received as the headline). A card opens `RuleDetailsDrawer`: **Overview** (terms, records, End rule while in use, "ended on … by …" once ended; a fixed footer with Download (Excel)) and **History**.
  - **Download (Excel):** `downloadRulePayments` in `lib/payments.ts` builds the .xlsx in the browser with SheetJS (loaded on click): a Payments sheet (₹ numbers, real dates, a total) and a Rule sheet. No file work on the server.
  - Empty states: `PaymentsEmpty`.

## 7. History

**Deal history** (`crm_deal_logs`):

| Entry | Written by |
|---|---|
| `payment_recorded`, `payment_voided` (amount, title, cycle, method, reference, reason) | the `payments_log` trigger, in the same statement |
| `moved` gains `paymentRuleFrom` (title, cycles, how many paid) and `paymentRuleTo` | `crm_deal_log_change` |
| `payment_overdue`: "₹X for “title” (n of N) went overdue", red, dated to its due date | **not stored**: worked out in `CrmRepository.dealHistory`'s query |

An overdue entry is a cycle whose due date has come (today included) with no
live payment for it paid on or before that date. It covers the pipeline's
rule in use and ended ones up to the day they ended; a void brings it back.
Its id is a stable hash of rule and cycle, so paging works. After a move, only
the current pipeline's rules count; the move entry records what was left.

**Rule history** (`payment_rule_logs`, §3) shows in Payment actions and in the
rule details drawer.

## 8. Database guards and cascades

- `payments_guard` trigger: a payment is never edited, is voided once, and its links can only be cleared.
- The tenant role has no DELETE on `payment_rules`, `payments` or `payment_rule_logs` (no UPDATE on the logs either).
- Deleting a pipeline deletes its rules; payments keep their copied title, amount and cycle, with `rule_id` cleared.
- Deleting a deal keeps its payments (`deal_id` cleared).

## 9. Tests and checks

- **Specs:** `src/payments/payments.service.spec.ts`: anchor by type, due dates, cycle pages, early payment, locked rule terms (409), rule logs, void, visibility.
- **Migrations:** each dry-run in a rolled-back transaction first (second active rule refused, same cycle twice refused, cross-tenant FK refused, log rows can't be edited, a move records the rules).
- **Read-only API checks** as Owner on the dev backend.
- **Still to do in the browser** (writes to the shared database, so by the user):
  - record, then void, a payment;
  - a rule with a past start date: the card turns Due and History shows "went overdue";
  - move a deal between pipelines with rules and check the move entry;
  - the ledger's filters, date and totals;
  - Download (Excel) opens in Excel or Google Sheets.

## 10. Todos

| # | Item | Notes |
|---|---|---|
| 1 | **Razorpay** | Payment links from a deal; webhooks that create the same `payments` rows. Blocked until the Razorpay keys are available. |
| 2 | **Invoices and receipts** | Auto-numbered (`INF-0001`, P5), as PDFs generated once and stored, so downloads are instant. |
| 3 | **Reminders before a due date** | Phase 4 of [notification-plan.md](notification-plan.md). Recording and voiding already notify the Owner and the deal's owner. |
| 4 | **Partial payments** | A cycle is paid in full or not at all today. |
| 5 | **Budgets and outgoings** | The old "Budget" half of the menu: money going out, budgets per pipeline or month, and later accounting ledgers. Not started. |
| 6 | Browser run-through | §9. |
| 7 | Optional speed-up | The rule payments route does a separate rule lookup; it could fold into one query (about one round trip). Not needed now. |
| 8 | Large rule downloads | The Excel file is built in the browser; only for rules with tens of thousands of payments would the rows need paging. Not needed now. |

## Appendix: the reference and what we changed

The reference (single company, single database) kept one active rule per
pipeline, matched payments to rules by title, stored the status on the
contact and recalculated it only on save, counted due dates two different
ways, allowed deletes, and logged a row on every deal when a rule was made.

| Reference | Ours |
|---|---|
| Status stored on the contact; one person in two pipelines clobbers it | Status per **deal**, computed when read |
| Updated only on save, so due dates pass unnoticed | Worked out from today on every read; no background job |
| Payments matched by title text | `rule_id` and `cycle_no` |
| Two ways to count the next due date | One schedule: anchor + (n − 1) × days |
| "Already paid?" by counting rows (races) | Unique `(rule_id, deal_id, cycle_no)` for live payments |
| Editing a rule rewrites paid cycles | Terms locked; end and add a new rule |
| Payments can be deleted | Voided with a reason |
| A row on every deal per rule | Rule history once per rule |
| Clients pipelines only, no tenants | All pipelines; `tenant_id`, RLS, composite FKs, company timezone |
