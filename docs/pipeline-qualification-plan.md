# Pipeline qualification plan

The design for deal **statuses**, **rating**, **disqualify**, **stage rules**
and **retargets**, for every pipeline type: Sales, Clients and Opportunities.
It also covers the **Qualification actions** card in Pipeline › Actions (today
a placeholder in `frontend/src/crm/components/CrmActions.tsx`).

- **Status:** plan only. Statuses redesigned and all questions answered 29 Dec 2026 (§2–§3, §12): a status is its own field on the deal, not its stage's type. Retargets deferred. Nothing built.
- **Replaces:** [pipeline-todo.md](pipeline-todo.md) §2. Once built, the as-built version
  becomes a new Part in [pipeline-module.md](pipeline-module.md), and this file is removed.
- **Related:** pipeline-module.md Part 1 (stages, board), Part 2 (assignment),
  Part 3 (deal transfer), Part 4 (permissions), Part 5 (deal history), Part 6
  (follow-ups), Part 7 (companies and opportunities); [payments-module.md](payments-module.md).

---

## 1. Why

"Won" and "Lost" are only stage **names** today (`crm/templates.ts`). The system
can't tell that a deal is closed, so none of these can be built:

- closing and reopening a deal, with a record of who did it and why;
- a lost or disqualified reason;
- going back to a lost client or company later (retargeting) while keeping the
  old deal's history;
- won/lost numbers in Reports that don't guess from stage names;
- stopping new follow-ups on closed deals.

Other CRMs keep where a deal is (stage) apart from whether it is still in play
(Pipedrive's open/won/lost, Salesforce's closed flags). We do the same with a
**status on the deal**, partly set by the app (new, follow-up states) and
partly chosen by hand (won, lost, disqualified…), shown on the card.

## 2. Decisions

| # | Decision | Status |
|---|---|---|
| Q1 | A deal has a **status**, its own field (`crm_deals.status`), separate from its stage. Some values are set by the app, others chosen by hand (§3). Which values a deal can have depends on its kind and pipeline type. Replaces "status = stage type" (28 Dec). | Agreed 29 Dec |
| Q2 | **Rating** on each deal: Hot, Warm or Cold (or none). A tag on the card that staff set. | Agreed |
| Q3 | **Disqualified** is a status, separate from Lost: the deal was never real (wrong fit, no budget, spam). It stays out of win/loss numbers. Needs a reason. Selectable at any stage. | Agreed |
| Q4 | **Stage rules**: a stage can require things before a deal enters it (§6). Managers can skip them with a permission. | Agreed |
| Q5 | **Retargets**: every pipeline has a hidden Retargets stage. **Open retargets** shows it as the first column. Closed deals can be sent there, one at a time or in bulk. | Deferred 29 Dec: to be discussed later (§7) |
| Q6 | Retargeting reuses the same deal, so the "one deal per client/company per pipeline" rule doesn't change and the history stays on one card. | Agreed |
| Q7 | Moving a closed deal (won, lost, disqualified) back is a **reopen**: the deal becomes **Reopened** (its own status), logged with an optional reason. Reopen has its own toggle in Deal permissions (Q14). | Agreed 29 Dec |
| Q11 | **While a follow-up is open** (scheduled, missed, awaiting approval, cancel requested), the status can't be changed by hand: the picker is disabled until the follow-up is completed (approved) or cancelled. | Agreed 29 Dec |
| Q12 | **No answer** is a follow-up outcome, not a free choice: the assignee picks it on the follow-up; the creator then approves it (the deal becomes No answer) or cancels it, with an optional reason. | Agreed 29 Dec |
| Q13 | **Won is set by hand only.** Recording a payment never changes the status. | Agreed 29 Dec |
| Q14 | **Who may set which status:** per pipeline, in the Assign deals drawer (Deal assign tab, below Methods), a **Deal permissions** card lists the statuses that can be chosen by hand, plus **Reopen**, each with a toggle, on by default. The toggles apply to the deal's **assignees** (whoever the deal is assigned to, staff or manager), not to roles. The Owner can always choose any. | Agreed 29 Dec |
| Q15 | **Reasons** for Lost and Disqualified (and the optional reopen reason) are **free text**. | Agreed 29 Dec |
| Q16 | The **Won and Lost stages stay in the templates**, as plain stage names. | Agreed 29 Dec |
| Q17 | **Stale after N days:** set per pipeline in the Assign deals drawer (Deal assign tab), in a card below Methods. | Agreed 29 Dec |
| Q18 | **Closed cards stay on the board.** A **Disqualified** card gets an overlay (Won and Lost cards don't): it can't be opened, and the only control is a **Disqualified ▾** button on the overlay whose menu offers **Reopen** (with the Reopen toggle). | Agreed 29 Dec |
| Q8 | Amount and close date: not part of this plan. | Deferred |
| Q9 | Qualification checklist (BANT): not chosen for now. | Deferred |
| Q10 | Pairing a Sales pipeline with a Clients pipeline, and calendar booking (pipeline-todo §2, 23 Nov): later, after this. | Deferred |

## 3. Deal status

### Values

Every label fits the card's bottom-left spot, beside its dot or icon. Colours
follow DESIGN.md: green when fine or done, red when something is wrong or
closed out, neutral otherwise; no amber.

| Value | Card label | Set by | Look | Where |
|---|---|---|---|---|
| `new` | New | app: the deal is created (by hand, from Clients/Companies, or an import) | neutral dot | all |
| `active` | Active | app: first remarks or first stage move while New; follow-up approved, cancelled or deleted. Also by hand. | green dot | all |
| `followup` | Follow-up | app: a follow-up is scheduled | green pulsing dot | all |
| `missed` | Missed | app: the follow-up failed | red dot | all |
| `to_approve` | To approve | app: the assignee completed the follow-up, or answered No answer | neutral dot | all |
| `no_answer` | No answer | app: the creator approved a No answer outcome (Q12) | neutral dot | all |
| `on_hold` | On hold | hand ("call me after Diwali") | neutral dot | all |
| `qualified` | Qualified | hand | green dot | Opportunities pipelines |
| `won` | Won | hand (Q13) | green tick | all |
| `lost` | Lost | hand, with a reason | red ✕ | all |
| `disqualified` | Disqualified | hand, with a reason (Q3) | red ⊘ | all |
| `reopened` | Reopened | app: a closed deal was reopened (Q7) | neutral ↺ | all |
| `retarget` | Retarget | app: the deal is sent to Retargets (later, §7) | neutral ↻ | all |

**Stale** (no activity for N days, N set per pipeline, Q17) is **not
stored**: worked out when read from the deal's last history entry, like the
payment status, and shown as an extra mark. It never replaces the status.
Closed deals are never stale.

Won, lost and disqualified are **closed**. The rest are open. **Churned** (a won client who stopped, Clients pipelines) is left out for now (29 Dec 2026).

### Rules

- **The app only moves open deals** that aren't On hold by hand, except that scheduling a follow-up on an On hold deal makes it Follow-up. It never moves a closed deal.
- **Follow-up lock (Q11):** while a follow-up is open, the hand picker is disabled; the status follows the follow-up (Follow-up → Missed / To approve → Active or No answer).
- **Closed deals** can't get new follow-ups. To work one again, reopen it (Q7); retargeting comes later (§7).
- **Reasons:** free text (Q15). Lost and Disqualified need one; a reopen takes an optional one.
- **Reopen:** a closed deal becomes **Reopened**; from there the usual rules apply (a follow-up makes it Follow-up, the picker can set Active and so on).
- **By kind:** the allowed values are checked by the server against the deal's kind and pipeline type (`qualified` on company deals in Opportunities pipelines).
- **Payments** stay their own mark (payments-module.md); nothing in payments sets the status.

### Data

- `crm_deals.status`: text, not null, default `'new'`, with a check on the values.
- `crm_deals.status_reason`, `status_changed_at`, `status_changed_by`.
- `crm_pipelines.status_permissions`: jsonb, the statuses (and `reopen`) a deal's assignee may choose by hand (Q14); all on by default.
- `crm_pipelines.stale_days`: smallint, null = Stale off; set in the Deal assign tab (Q17).
- **Backfill:** deals with remarks or any stage move become `active`, others `new`; deals with an open follow-up take its state. Stages named Won/Lost don't set a status (they are just names); the owner can bulk-set later.
- The follow-up triggers set the status in the same statement as the follow-up change, so there is no extra round trip.

### Card and drawer

- **Card:** the status takes the bottom-left spot (it replaces today's follow-up mark, since follow-up states are statuses now). With a payment rule, the status and the ₹ mark take turns there every 3 seconds, as today; Stale joins the turn when it applies. The full wording and reason are in the tooltip.
- **Disqualified overlay (Q18):** a Disqualified card stays in its column under a muted overlay. Clicking the card does nothing; the overlay's **Disqualified ▾** button opens a menu with **Reopen** (asks for an optional reason). Without the Reopen toggle, the menu explains that the owner can reopen it. It can't be dragged. Won and Lost cards look normal apart from their status mark, and **can still be dragged** between stages without reopening (the status stays).
- **Deal drawer:** a **Status** row with a picker, like the Owner field: the statuses this person may choose (Q14), disabled with a note while a follow-up is open. Lost and Disqualified ask for a reason. For a closed deal the picker offers **Reopen**.
- **Assign deals drawer, Deal assign tab**, below Methods: a **Stale** card (off, or after N days) and the **Deal permissions** card (a toggle per hand-chosen status, and Reopen).
- **Board filter:** a Status section (later: facets for payment, follow-up, origin).

## 4. Rating

- `crm_deals.rating`: `hot`, `warm`, `cold` or null.
- Set from the card menu and the deal drawer. It shows as a small tag on the card (hot red, warm and cold neutral; no amber).
- Logged in History (`rating_changed`).
- The board filter gets "Rating" (optional, later).

## 5. Disqualify

- **Disqualified** is a status (§3), chosen in the drawer's Status picker or from the card menu, at any stage, with a reason.
- The deal stays in its stage under the overlay (Q18).
- **Requalify** is a reopen from the overlay's menu (Q7): the deal becomes Reopened.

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
- Set in the Qualification actions drawer, per stage.

## 7. Retargets

> **Deferred (29 Dec 2026):** to be discussed later. The notes below are the earlier idea, kept for that discussion.

**The stage:** named "Retargets", always position 0 and hidden on the board
until someone clicks **Open retargets** in the board header. The choice is
remembered per person in localStorage. Each pipeline has exactly one; it can't
be deleted or reordered (a flag on the stage, unique per pipeline).

**Getting in:** sets the status to `retarget`.
- **One deal:** "Retarget" in the card menu and the deal drawer.
- **Bulk:** the Deal transfer drawer gets a third action, **Retarget**, next to
  Move and Add. It reuses step 1 (pick stages or statuses, for example every
  Lost deal) and skips the destination step. The board's selection bar gets
  "Move to Retargets" for hand-picked cards.
- **Which deals:** closed ones only, by default (open question 3).

**Getting out:** dragging a card from Retargets into another stage makes it
Active (a reopen, Q7), and stage rules apply.

**History:** `retargeted` is logged with the status the deal had. The earlier
lost or disqualified step stays in History.

## 8. Permissions

**Per pipeline (Q14):** the Deal permissions card in the Assign deals drawer
decides which statuses the pipeline's assigned users may choose by hand.

**Per role** (`access_items`, `DEFAULT_ROLE_ACTIONS`, backfilled in the migration):

| Key | Name | Manager | Staff |
|---|---|---|---|
| `crm.qualification` | Qualification actions (the card: stage rules) | ✓ | |
| `crm.retarget` | Retarget deals (later, with §7) | ✓ | |
| `crm.skip_rules` | Skip stage rules | ✓ | |

Rating needs no permission: anyone who can see the deal can rate it. Choosing
a status needs only that the deal is visible to the person and the pipeline's
toggle for that status is on.

## 9. History actions

Added to `CRM_DEAL_LOG_ACTIONS` and the log's check constraint:
`status_changed` (from, to, reason, and whether the app or a person set it),
`reopened`, `retargeted`, `rating_changed`, `stage_rules_skipped`.

- Written by the deal trigger when `status` changes, so a status change needs no second write.
- Status changes the app makes from a follow-up are marked automatic (greyed, like other automatic entries).
- `DealHistory.tsx` gets a line for each; Lost, Disqualified and Missed in soft red.

## 10. API

| Method | Path | Notes |
|---|---|---|
| PATCH | `/crm/deals/:id/status` | `{ status, reason? }`; checks kind, the follow-up lock, the pipeline's toggles, and reasons |
| PATCH | `/crm/pipelines/:id/status-settings` | `{ statuses, reopen, staleDays }`; what assignees may choose (Q14) and the Stale days (Q17), with the assignment settings' permission |
| PATCH | `/crm/stages/:id` | existing; adds `rules` (`crm.qualification`) |
| PATCH | `/crm/deals/:id` | existing (stage moves); checks stage rules |
| PATCH | `/crm/deals/:id/rating` | `{ rating }` |
| POST | `/crm/deals/retarget` | later (§7): `{ dealIds }` or `{ stageIds }`, in chunks like transfer |

Board, card and deal responses gain `status`, `statusReason` and `stale`.

Errors: `followup_open` (409), `status_not_allowed` (403, includes reopen), `status_not_for_kind`
(400), `reason_required` (400), `stage_rules_unmet` (409), `retarget_open_deal` (400).

## 11. Reports

Won, lost and disqualified counts come from History entries (`status_changed`),
not from where cards sit now. A retargeted deal still counts as lost in the
month it was lost.

## 12. Open questions

Answered 29 Dec 2026: reasons are free text (Q15); the Won/Lost stages stay in
the templates (Q16); Stale days per pipeline (Q17); closed cards stay, with an
overlay on Disqualified ones (Q18); the toggles are for assignees, not roles
(Q14). Retargeting, with its owner and date questions, is deferred (§7).

Also answered 29 Dec: Churned is left out for now; Won and Lost cards can be
dragged between stages without reopening.

Lost cards aren't dimmed: only Disqualified cards get the overlay (29 Dec).

Nothing is open; ready to build (retargeting aside).

## 13. Build order

1. **Migration:** deal `status`, `status_reason`, `status_changed_at/by`, `rating`; pipeline `status_permissions` and `stale_days`; stage `rules`; the follow-up and deal triggers setting and logging the status; the backfill; the access items and history actions. Dry-run it in a rolled-back transaction, then `pnpm db:migrate`.
2. **Backend:**
   - The status endpoint with its checks, and the status-permissions endpoint.
   - The No answer outcome on follow-ups (assignee picks it, creator approves or cancels).
   - Stage rules in the stage move, bulk move and transfer, inside the existing statements.
   - Rating endpoint; follow-up creation refused on closed deals; Stale worked out in the board query.
   - Specs for each rule.
3. **Frontend:**
   - The status mark on the card (taking turns with ₹), the Status picker in the drawer, reason prompts.
   - The Stale and Deal permissions cards in the Assign deals drawer.
   - The Disqualified overlay with its Reopen menu.
   - The No answer outcome in the follow-up drawer.
   - The Qualification actions drawer (stage rules), rating tag and menu items.
   - History lines.
4. **Docs:** move this into pipeline-module.md as a new Part and remove pipeline-todo §2.

## 14. Verification

- **Migration dry-run:**
  - Existing deals get New or Active, or their follow-up's state.
  - Scheduling, failing, completing and approving a follow-up moves the status and logs it.
  - A closed deal isn't moved by a follow-up.
- **Backend specs** for: the follow-up lock, toggles per pipeline, statuses by kind, reasons required, reopen, follow-ups refused on closed deals, stage rules blocking and skipping.
- **Read-only API checks** as Owner, Manager and Staff. Nothing writes to the
  shared database outside rolled-back transactions.
- **In the browser** (the user):
  - Schedule a follow-up: the card shows Follow-up and the picker locks; let it go Missed; complete and approve it: Active.
  - No answer: the assignee picks it, the creator approves: No answer.
  - Mark Lost (reason asked), then reopen.
  - Turn a status off in Deal permissions: staff can't choose it.
  - Disqualify a deal: the overlay appears and only Reopen opens it again (Reopened).
  - Set Stale to 1 day: an untouched deal shows Stale the next day.
