# CRM statuses

Every deal and opportunity has a **status**: where it stands, kept apart from
its stage (where it sits on the board). Some statuses are set by the app (New,
Active, No answer, Reopened). The others are chosen by hand: On hold,
Qualified, Won, Lost and Disqualified. While a follow-up is open, the card
shows the follow-up's state instead.

- **Status:** built 29 Dec 2026. Migration `20261229090828_deal_status` is applied.
- **Decisions:** Q1, Q3, Q7 and Q11–Q18 in [pipeline-qualification-plan.md](pipeline-qualification-plan.md) §2. The rest of that plan (rating, stage rules, retargets) isn't built.
- **Related:** [pipeline-module.md](pipeline-module.md) covers the board (Part 1), assignment (Part 2), deal history (Part 5), follow-ups (Part 6) and opportunities (Part 7). Payments stay a separate mark; see [payments-module.md](payments-module.md).

---

## 1. Values

Each label fits the card's bottom-left spot, next to its dot or icon. Colours
follow DESIGN.md: green when fine or done, red when something is wrong or the
deal was closed out, blue for New, pink for Reopened, neutral otherwise. There's no amber.

**Stored** (`crm_deals.status`):

| Value | Label | Set by | Look | Where |
|---|---|---|---|---|
| `new` | New | App, when the deal is created: by hand, from Clients/Companies, or by import | blue dot and text | all |
| `active` | Active | App: the first remarks or stage/pipeline move while New; a follow-up approved, cancelled or deleted (§2). Also by hand. | green dot | all |
| `no_answer` | No answer | App: the creator approves a No answer follow-up (§3) | neutral dot | all |
| `on_hold` | On hold | Hand | neutral dot | all |
| `qualified` | Qualified | Hand | green dot | opportunities only |
| `won` | Won | Hand only; payments never set it | green tick | all |
| `lost` | Lost | Hand, with a reason | red ✕ | all |
| `disqualified` | Disqualified | Hand, with a reason. Not a real deal (wrong fit, spam); kept out of win/loss numbers | red ⊘ | all |
| `reopened` | Reopened | App: a closed deal was reopened | pink ↺ | all |

**Shown, not stored.** While a follow-up is open, the card and drawer show its
state instead of the stored status. Closed deals always show their stored
status.

| Shown | Label | When | Look |
|---|---|---|---|
| `followup` | Follow-up | A follow-up is scheduled or a cancel was requested | green pulsing dot |
| `missed` | Missed | Its time passed without an outcome | red dot |
| `to_approve` | To approve | The assignee completed it, or reported No answer | neutral dot |

**Stale** is worked out when the deal is read. It applies when the pipeline
has Stale days set and the deal's latest history entry is older than that (or
its creation date, if it has no history). It's shown **in place of** the
stored status (neutral clock icon), never next to it. Any activity (remarks, a
move, a status change, a follow-up) clears it. Closed deals are never stale.

What the card shows, first match wins: the open follow-up's state (Follow-up,
Missed, To approve), then Stale, then the stored status. Closed deals always
show their own status.

**Closed** means `won`, `lost` or `disqualified`; every other status is open.
Churned is left out for now, and Retarget is deferred (plan §7).

## 2. Rules

- **App changes are triggers in the same statement**, so they add no round trip:
  - **New → Active**: on remarks, a stage move or a pipeline move (`crm_deals_status_auto`).
  - **Follow-up approved**: the deal becomes No answer if the outcome was `no_answer`. Otherwise it becomes Active if it was New, No answer, On hold or Reopened (`crm_deal_status_from_followup`).
  - **Follow-up cancelled or deleted**: New → Active.
  - **No trigger ever changes a closed deal.**
- **Follow-up lock:** while a follow-up is open (scheduled, missed, awaiting approval, cancel requested), the status can't be changed by hand. The server returns 409 `followup_open`, and the picker is disabled with a note.
- **Closed deals take no follow-ups.** The `calendar_followup_open_deal` trigger refuses them, and the API returns 409 `deal_closed`. The drawer hides Schedule follow-up on a closed deal. To work on the deal again, reopen it.
- **Reasons** are free text, up to 500 characters:
  - Lost and Disqualified need one.
  - Reopen takes an optional one.
  - Other statuses take no reason.
- **Reopen:** only a closed deal can be reopened, and it becomes **Reopened**. A closed deal can't be set to any other status. After a reopen, the usual rules apply.
- **By kind:** Qualified is for opportunities (company deals) only. Anything else returns 400 `status_not_for_kind`.
- **Won and Lost cards** can still be dragged between stages; their status stays.

## 3. No answer

No answer is a follow-up **outcome**, not a free choice:

1. On the day of the follow-up, or once it was missed, the **assignee** picks **No answer**, with optional notes. The follow-up becomes completed with `outcome = 'no_answer'` and waits for approval; the card shows To approve.
2. The **creator** (or the Owner) either:
   - **approves** it: the deal becomes No answer; or
   - **cancels** it with an optional reason (`cancel_no_answer`): the follow-up is cancelled and the deal follows the cancel rule in §2.

Completing a follow-up normally, rescheduling it or reopening it clears the outcome.

## 4. Who may choose what

The pipeline decides which statuses a deal's **assignee** may choose by hand,
whether staff or a manager. The setting applies to whoever the deal is
assigned to, not to roles:

- It's set in **Assign deals › Deal assign › Deal permissions**: one toggle each for Active, On hold, Qualified (opportunity pipelines only), Won, Lost, Disqualified and **Reopen**.
- A missing key counts as on, so everything is allowed by default.
- When a toggle is off, the server returns 403 `status_not_allowed`.
- The **Owner** can always choose any status.
- **Deleting deals isn't here.** It's the role's `crm.delete` action (role-permissions.md), the same for every pipeline. A per-pipeline Delete toggle was tried on 29 Dec 2026 and dropped, so there's only one place to set it.

People see only the deals in their scope (managers and staff see their own
deals; the Owner sees all). A deal out of scope returns 404.

## 5. Data

- **`crm_deals`:**
  - `status`: text, not null, default `'new'`, with check `crm_deals_status`.
  - `status_reason`: up to 500 characters, check `crm_deals_status_reason_length`.
  - `status_changed_at`, `status_changed_by` (foreign key to users, set to null on delete).
- **`crm_pipelines`:**
  - `status_permissions`: jsonb, default `{}`. Holds the Deal permissions toggles (`CRM_STATUS_CHOICES`).
  - `stale_days`: smallint, 1–365, or null when Stale is off.
- **`calendar_events.outcome`:** `no_answer` or null.
- **History:**
  - Changes made by hand log `status_changed` with `{ from, to, reason }` and the actor. The entry is written when `status_changed_at` changes.
  - Follow-up entries carry `outcome`.
  - Automatic changes by triggers aren't logged separately; the follow-up or remarks entry covers them.
- **Backfill:** deals with remarks or past activity (a stage move, move, remarks or approved follow-up) became `active` (450 deals); the rest became `new` (1,039).
- Constants live in `src/db/schema.ts`: `CRM_DEAL_STATUSES`, `CRM_CLOSED_STATUSES` and `CRM_STATUS_CHOICES`.

## 6. API

| Method | Path | Body | Policy |
|---|---|---|---|
| `PATCH` | `/crm/deals/:id/status` | `{ status, reason? }`. `status` is one of `CRM_STATUS_CHOICES`: a status that can be chosen by hand, or `reopen` | `crm` use |
| `PUT` | `/crm/pipelines/:id/status-settings` | `{ statusPermissions, staleDays }` | `crm` assign |

- **`PATCH` responses:**
  - Success returns `{ status, statusReason }`.
  - **400:** a bad or unchanged status, a missing or unwanted reason, Reopen on an open deal, or a closed deal set to anything but Reopen.
  - **403** `status_not_allowed`.
  - **404:** the deal is out of scope or the person isn't a pipeline member.
  - **409:** `followup_open`, or the deal changed meanwhile.
- **`PUT`** returns the assignment overview. Unknown toggle keys, or values that aren't true or false, return 400.
- **Reads:**
  - `GET /crm/pipelines` and the assignment overview include `statusPermissions` and `staleDays`.
  - Board cards and the single-deal fetch include `status`, `statusReason` and `stale`.
- **Follow-up steps:** `no_answer` (the assignee; optional `completionRemarks`) and `cancel_no_answer` (the creator or Owner; optional `cancelReason`).

Code:
- `crm.service.ts` `setStatus`;
- `crm.repository.ts` `statusContext`, `setStatus`, `staleSql`;
- `crm-assignment.*` `setStatusSettings`;
- `calendar/followup-rules.ts`.

## 7. Frontend

- **`lib/dealStatus.ts`:**
  - `DEAL_STATUS` holds the labels, tones and shapes.
  - `shownStatus` works out what the card shows: the follow-up's state first, then the stored status.
  - `STATUS_CHOICES`, `choiceFits` and `mayChoose` decide what can be chosen.
- **Kanban card** (`KanbanCard.tsx`), bottom-left spot, one mark with no taking turns:
  - **Pipeline with a payment rule:** the payment status (Paid, due soon, Due). Dues come first, so the deal status isn't shown on the card; it's in the drawer.
  - **No payment rule:** the shown status (`shownStatus`): the follow-up's state, else Stale, else the stored status.
  - Hovering the mark shows the app's tooltip (`components/Tooltip.tsx`, not the browser's): the label, what it means, the follow-up's due time and the owner. Reasons are only in History.
- **Disqualified overlay** (`DisqualifiedOverlay.tsx`):
  - The card is muted. It can't be opened, dragged or selected.
  - **Disqualified ▾** offers Reopen (optional reason) and Delete (the role's Delete deals permission, with the usual confirm).
  - Without the Reopen toggle, the menu says only the Owner can reopen it.
- **Deal drawer** (`DealStatusPicker.tsx`):
  - A **Status** row under Owner.
  - Locked while a follow-up is open.
  - Lost and Disqualified ask why; Reopen may say why.
- **Deal assign tab** (`assign/StatusSettings.tsx`):
  - **Stale**: a switch, and a days stepper (− 14 days +). No Save button: the switch saves at once (on with the days shown), and the days save 0.6 s after the last change.
  - **Deal permissions**: one switch per choice, saved on toggle.
- **Follow-up drawer:**
  - **No answer** for the assignee; **Cancel follow-up** for the creator on a No answer awaiting approval.
  - The outcome box reads "Outcome: No answer".
- **Deal history:**
  - Status lines: "changed the status from X to Y", or "reopened this deal". Lost and Disqualified lines are red.
  - Follow-up lines say "got no answer on" and "approved …: no answer".

## 8. Tests and checks

- **Specs:**
  - `src/crm/crm-status.spec.ts`: the lock, toggles and Owner override, reasons, reopen, kinds, scope, and conflicts.
  - `src/calendar/followup-rules.spec.ts`: the No answer steps and outcome clearing.
- **In the browser:**
  1. Schedule a follow-up: the card shows Follow-up and the picker locks. Let it go Missed. Complete it and approve it: the deal becomes Active.
  2. No answer: the assignee picks it, and the creator approves it, so the deal becomes No answer. Or the creator cancels it.
  3. Mark a deal Lost (a reason is asked for), then reopen it: Reopened.
  4. Turn a status off in Deal permissions: staff can't choose it, and the Owner still can.
  5. Disqualify a deal: the overlay appears, and only Reopen brings it back.
  6. Set Stale to 1 day: an untouched deal shows Stale the next day.

## 9. Later

- A Status section in the board filter.
- Retarget (plan §7) and Churned.
- Won/lost numbers in Reports from the status, not from stage names.
