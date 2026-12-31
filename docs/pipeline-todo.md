# Pipeline to do

What's left for the Pipeline (once called CRM). Everything built so far is in **[pipeline-module.md](pipeline-module.md)**.

| # | Item | Blocked by |
|---|---|---|
| 1 | Payment actions: Razorpay | the Razorpay keys |
| 2 | Qualification actions | planned in [pipeline-qualification-plan.md](pipeline-qualification-plan.md) |
| 3 | Open questions | decisions (some set for 24 Dec 2026) |
| 4 | Manual run-throughs | nothing |

---

## 1. Payment actions: Razorpay

The **Payment actions** card (a pipeline's payment rule), recording payments on deals and the Payments ledger are built: see [payments-module.md](payments-module.md), whose §10 lists what's left (collecting payments online among it).

**Blocked by:** the Razorpay keys (test and live) haven't been handed over yet.

**To decide when they arrive:**
1. **What the card does:** for example create a payment link for a deal, see whether it was paid, and move the deal to a stage when payment lands.
2. **Where the keys live:** one Razorpay account for the platform, or each company connects its own (multi-tenant).
3. **Webhooks:** Razorpay calls the backend when a payment completes. That needs a public endpoint with signature checks; it records the cycle in the existing `payments` ledger, like a payment recorded by hand.

---

## 2. Qualification actions

The **Qualification actions** card in Pipeline › Actions is a placeholder. Its design is **[pipeline-qualification-plan.md](pipeline-qualification-plan.md)** (28 Dec 2026): stage types (won, lost, disqualified, retarget), rating, disqualify, stage rules and retargets. Pipeline pairing and calendar booking, below, come after it.

**What it covers (as described on 23 Nov):**
- a **qualification stage** for deals: deals are qualified before they move on
- **pairing between the sales pipeline and the client pipeline:** a qualified deal in sales continues in a client pipeline
- later, **calendar booking pairing:** qualification or the next step books a slot in the Calendar module

**Decisions needed (in its own doc):**
1. How a stage is marked as the qualification stage, and what "qualified" records (a flag, answers, a score).
2. How two pipelines are paired, and what happens to the deal: moved, added (like Deal transfer's Add), or linked.
3. Whether owners carry over or follow the client pipeline's assignment rule.
4. What the Calendar module needs to exist first.

---

## 3. Open questions

- **Clients page settings for staff** (to discuss 24 Dec 2026): whether the Clients page limits what staff see. It affects whom staff can pick when creating follow-ups (F7).
- **A creator who loses access to a pipeline** (to discuss 24 Dec 2026): what happens to the follow-ups they created there.
- **Pipeline-wide history panel:** the activity log was built per deal (the History tab). A panel listing a whole pipeline's changes (rules, access lists, bulk tools) wasn't built.
- **Follow-up reminders:** should the assignee get a notification before the due time? Planned: 15 minutes before ([notification-plan.md](notification-plan.md), Phase 3). Assignments, steps and missed times already notify.
- **Follow-up reopen:** reopening completed or cancelled follow-ups is Owner-only (like tasks). Should the creator also be able to?
- **More than one contact per company** ([Part 7](pipeline-module.md#part-7-opportunities) B7): today each company has one required contact person, stored on the company. If several are needed: a `company_contacts` table (name, role, phone, email, primary) owned by the company, and a point of contact on an opportunity. Contacts stay out of Clients (decided 28 Dec 2026).
- **Amount and close date** on opportunities (and deals): not wanted yet.
- **Changing a pipeline's type** from Manage pipelines while it's empty (the API already allows it).
- **A completed follow-up on a deal that changes owner** stays with the old assignee until it's approved or cancelled; the new owner can't add another until then.

## 4. Manual run-throughs

- [ ] Companies and opportunities checklist ([pipeline-module.md Part 7 §7](pipeline-module.md#part-7-opportunities)).
- [ ] Deal assignment checklist ([pipeline-module.md Part 2 §8](pipeline-module.md#part-2-deal-assignment)).
- [ ] Deal transfer checklist ([pipeline-module.md Part 3 §8](pipeline-module.md#part-3-deal-transfer)).
