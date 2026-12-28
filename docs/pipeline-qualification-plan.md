# Pipeline qualification plan

The design for the **Qualification actions** card in Pipeline › Actions (today a
placeholder in `frontend/src/crm/components/CrmActions.tsx`). It covers deal
**statuses** (stage types), **rating**, **disqualify**, **stage rules** and
**retargets**, for every pipeline type: Sales, Clients and Opportunities.

- **Status:** plan only (28 Dec 2026). Nothing built.
- **Replaces:** [pipeline-todo.md](pipeline-todo.md) §2. Once built, the as-built version
  becomes a new Part in [pipeline-module.md](pipeline-module.md), and this file is removed.
- **Related:** pipeline-module.md Part 1 (stages, board), Part 3 (deal transfer),
  Part 4 (permissions), Part 5 (deal history), Part 6 (follow-ups), Part 7
  (companies and opportunities).

---

## 1. Why

"Won" and "Lost" are only stage **names** today (`crm/templates.ts`). The system
can't tell that a deal is closed, so none of these can be built:

- reopening a closed deal, with a permission and a record of it;
- a lost or disqualified reason;
- going back to a lost client or company later (retargeting) while keeping the
  old deal's history;
- won/lost numbers in Reports that don't guess from stage names;
- stopping new follow-ups on closed deals.

Other CRMs mark stages as closed (Salesforce `IsClosed`/`IsWon`, HubSpot closed
won/lost, Zoho, Frappe). We take the same approach: a **stage type**.

## 2. Decisions

| # | Decision | Status |
|---|---|---|
| Q1 | Each stage has a **type**: `open`, `won`, `lost`, `disqualified` or `retarget`. A deal's status is its stage's type. | Agreed |
| Q2 | **Rating** on each deal: Hot, Warm or Cold (or none). A tag on the card that staff set. | Agreed |
| Q3 | **Disqualify** is separate from Lost: the deal was never real (wrong fit, no budget, spam). It stays out of win/loss numbers. Needs a reason. | Agreed |
| Q4 | **Stage rules**: a stage can require things before a deal enters it (see §6). Managers can skip them with a permission. | Agreed |
| Q5 | **Retargets**: every pipeline has a hidden Retargets stage. **Open retargets** shows it as the first column. Closed deals can be sent there, one at a time or in bulk. | Agreed |
| Q6 | Retargeting reuses the same deal, so the "one deal per client/company per pipeline" rule doesn't change and the history stays on one card. | Agreed |
| Q7 | Moving a deal out of a closed stage (won, lost, disqualified) into an open one is a **reopen**: logged, optional reason, own permission. | Agreed |
| Q8 | Amount and close date: not part of this plan. | Deferred |
| Q9 | Qualification checklist (BANT): not chosen for now. | Deferred |
| Q10 | Pairing a Sales pipeline with a Clients pipeline, and calendar booking (pipeline-todo §2, 23 Nov): later, after this. | Deferred |

## 3. Statuses (stage types)

**Data:**
- `crm_pipeline_stages.type`: text, not null, default `'open'`, with a check on
  the five values.
- Each pipeline has **exactly one** `retarget` stage, created with the pipeline.
  It can't be deleted, reordered or changed to another type. Enforced with a
  partial unique index on `(pipeline_id) where type = 'retarget'`.
- Every pipeline needs at least one `won` and one `lost` stage (see open
  question 2). `disqualified` is optional.

**Backfill** (in the migration):
- Existing stages named "Won" become `won`, "Lost" becomes `lost` (case-insensitive,
  trimmed). Everything else stays `open`.
- Each existing pipeline gets its Retargets stage.
- The owner can fix the types afterwards in Manage stages.

**Templates** (`crm/templates.ts`): Sales and Opportunities mark Won and Lost.
The Clients template ("Churned") gets `lost`.

**On a deal** (`crm_deals`):
- `closed_at`, `closed_by`: set when the deal enters a won, lost or disqualified
  stage, and cleared when it's reopened.
- `close_reason`: required for lost and disqualified (see open question 1).
- Set in the same statement as the stage change (no extra round trip).

**Board:**
- Won, lost and disqualified columns are styled as closed (muted header with a
  type badge).
- Dragging a card into a lost or disqualified column opens a small reason
  prompt before it saves. Won saves straight away.
- The Manage stages drawer gets a type picker per stage.

**Follow-ups:** a deal in a closed stage can't get a new follow-up. An active
follow-up when a deal closes stays as it is (open question 5).

## 4. Rating

- `crm_deals.rating`: `hot`, `warm`, `cold` or null.
- Set from the card menu and the deal drawer. It shows as a small coloured tag
  on the card. Hot uses the danger colour, warm amber, cold the ink colour.
- Logged in History (`rating_changed`).
- The board filter gets "Rating" (optional, later).

## 5. Disqualify

- A **Disqualify** action on the card menu and in the drawer moves the deal to
  the pipeline's disqualified stage with a reason.
- If the pipeline has no disqualified stage, the action is hidden. The owner
  adds one in Manage stages.
- **Requalify** is a reopen (Q7): drag it back to an open stage.

## 6. Stage rules

Rules sit on a stage and are checked when a deal **enters** that stage, by drag,
bulk move or transfer. These are the rules to start with:

| Rule | Meaning |
|---|---|
| Rating set | The deal has a rating. |
| Remarks filled | The deal has remarks. |
| Follow-up done | The deal has at least one approved follow-up. |
| Owner set | The deal is assigned to someone. |

- **Data:** `crm_pipeline_stages.rules` jsonb, for example
  `{"rating": true, "remarks": true}`. It's validated by the DTO, so unknown
  keys are refused.
- **Checking:** done in the same statement as the move (a `where` on the target
  stage's rules), so a blocked move costs no extra round trip. A blocked move
  returns 409 `stage_rules_unmet` with the missing items, and the board shows
  them.
- **Bulk moves and transfers:** deals that fail the rules are skipped and
  counted, like duplicates are today ("3 skipped: rules not met").
- **Skip:** people with **Skip stage rules** pass anyway. The skip is logged in
  History.
- Set in the Manage stages drawer, per stage.

## 7. Retargets

**The stage:** type `retarget`, named "Retargets", always position 0 and hidden
on the board until someone clicks **Open retargets** in the board header. The
choice is remembered per person in localStorage, like the Companies tab.

**Getting in:**
- **One deal:** "Retarget" in the card menu and the deal drawer.
- **Bulk:** the Deal transfer drawer gets a third action, **Retarget**, next to
  Move and Add. It reuses step 1 (pick stages, for example everything in Lost)
  and skips the destination step, because it stays in the same pipeline. The
  board's selection bar gets "Move to Retargets" for hand-picked cards.
- **Which deals:** closed ones only, by default (open question 3).

**Getting out:** dragging a card from Retargets into an open stage is a reopen
(Q7), so stage rules apply.

**History:** `retargeted` is logged with the stage the deal came from. The
earlier won, lost or disqualified step stays in History, so retargeting doesn't
erase the loss.

**Owner on retarget:** see open question 4.

**Retarget date:** see open question 6.

## 8. Permissions (Actions tab)

New actions under the Pipeline menu (`access_items`, `DEFAULT_ROLE_ACTIONS` in
`backend/src/access/permissions.ts`, backfilled in the migration):

| Key | Name | Manager | Staff |
|---|---|---|---|
| `crm.qualification` | Qualification actions (the card: stage types and rules) | ✓ | |
| `crm.reopen` | Reopen closed deals | ✓ | |
| `crm.disqualify` | Disqualify deals | ✓ | ✓ |
| `crm.retarget` | Retarget deals | ✓ | |
| `crm.skip_rules` | Skip stage rules | ✓ | |

Rating needs no permission: anyone who can see the deal can rate it.

The Qualification actions card opens a drawer with the selected pipeline's
stages, their types and their rules. It sits under "See the Actions tab", like
the other cards.

## 9. History actions

Added to `CRM_DEAL_LOG_ACTIONS` and the log's check constraint:
`closed_won`, `closed_lost`, `disqualified`, `reopened`, `retargeted`,
`rating_changed`, `stage_rules_skipped`.

- The existing `stage_changed` trigger writes the closed and reopened entries
  when the stage type changes. Then a drag needs no second write.
- `DealHistory.tsx` gets a line for each action.

## 10. API

| Method | Path | Notes |
|---|---|---|
| PATCH | `/crm/stages/:id` | existing; adds `type` and `rules` (`crm.qualification`) |
| PATCH | `/crm/deals/:id` | existing (stage moves go through it); adds `reason`; checks rules and reopen |
| PATCH | `/crm/deals/:id/rating` | `{ rating }` |
| POST | `/crm/deals/:id/disqualify` | `{ reason }` |
| POST | `/crm/deals/retarget` | `{ dealIds }` or `{ stageIds }`, in chunks like transfer |

Errors: `stage_rules_unmet` (409), `reason_required` (400), `reopen_forbidden`
(403), `retarget_open_deal` (400).

## 11. Reports

Won, lost and disqualified counts come from History entries (`closed_won`,
`closed_lost`, `disqualified`), not from where cards sit now. A retargeted deal
still counts as lost in the month it was lost.

## 12. Open questions

1. **Lost and disqualified reasons:** free text, or a list the owner sets up per
   company (Price, Timing, Competitor, No budget…) plus "Other"? A list makes
   reports possible.
2. **Must every pipeline have a won and a lost stage?** Recommended yes, except
   the Clients template, which may only need lost ("Churned").
3. **Which deals can be retargeted:** only lost and disqualified, or won too?
   Recommended: lost and disqualified only. A won company coming back is an
   upsell, which is a new deal.
4. **Owner on retarget:** keep the old owner, or run the pipeline's assignment
   rule again (round robin)? Maybe a choice in the bulk drawer.
5. **An active follow-up when a deal closes:** leave it, cancel it, or block
   closing until it's done?
6. **Retarget date:** an optional "retarget on" date that shows the card as due
   and can create a follow-up that day.
7. **Closed cards on the board:** keep them forever, or hide them after a time
   (for example 30 days) with a "Show older" link?

## 13. Build order

1. **Migration:** stage `type` and `rules`, deal `closed_at`, `closed_by`,
   `close_reason` and `rating`, the Retargets stage, the backfill, the access
   items and the new history actions. Dry-run it in a rolled-back transaction,
   then `pnpm db:migrate`.
2. **Backend:**
   - Stage type and rules in the CRM stage endpoints.
   - Rule and reopen checks in the stage move, bulk move and transfer, inside
     the existing statements.
   - The rating, disqualify and retarget endpoints.
   - Follow-up creation refused on closed deals.
   - Specs for each rule.
3. **Frontend:**
   - The Qualification actions drawer.
   - Closed-column styling, the reason prompt, the rating tag and menu items.
   - Open retargets, and the Retarget action in Deal transfer.
   - History lines.
4. **Docs:** move this into pipeline-module.md as a new Part and remove pipeline-todo §2.

## 14. Verification

- **Migration dry-run:**
  - Existing Won and Lost stages get their types.
  - Every pipeline gets exactly one Retargets stage.
  - A second retarget stage is refused.
  - Existing deals are unchanged.
- **Backend specs** for: rules blocking and skipping, reasons required, reopen
  needing `crm.reopen`, retarget refusing open deals, and follow-ups refused on
  closed deals.
- **Read-only API checks** as Owner, Manager and Staff. Nothing writes to the
  shared database outside rolled-back transactions.
- **In the browser** (the user):
  - Drag into Lost: a reason is asked for.
  - Drag back out: it reopens, with the permission check.
  - Bulk-retarget everything in Lost.
  - Open retargets shows the column first.
  - A stage rule blocks a move, and a manager can skip it.
