# Proposals & Quotes

> Built 2 Jan 2027: the v1 in [proposals-and-quotes-plan.md](proposals-and-quotes-plan.md) §0.
> Where the two differ, this page is right.

A company writes a **quote** (a form, one fixed layout) or a **proposal** (A4 pages made of
blocks) for a client, a company or a deal, prints it or saves the PDF, and marks it sent,
accepted or declined. The app doesn't send anything itself yet.

## 1. Statuses

| From | To |
|---|---|
| Draft | Sent |
| Sent | Accepted, Declined, Draft (**Revise**) |
| Declined | Draft (**Revise**) |
| Accepted | nothing: duplicate it instead |

- **Expired** isn't stored. A sent document past its valid-until date reads as expired, by
  Indian time. It can still be accepted, declined or revised.
- **Only a draft can be edited.** Everything else answers 409.
- **Sending freezes a version** in `proposal_versions`: content, totals, company details and file
  keys. Revising and sending again makes the next version. Sent documents always render from
  their version, and the app's database role can't update or delete one.
- **Archive** is separate from the status and can be undone. Only a draft that was never sent can
  be deleted; its number isn't used again.

## 2. Deals

- A deal's drawer lists its quotes and proposals that this person can see, and can start one.
- A trigger writes `proposal_created`, `_sent`, `_reopened`, `_accepted` and `_declined` to the
  deal's history. Like any entry, that counts as activity, so the deal stops being Stale.
- **Won is never set from here**, and an open follow-up never blocks anything.
- Starting one from a deal needs the deal to be yours, in a pipeline you can open.
- Deleting the deal, client or company keeps the document: it has its own copy of the customer.

## 3. What a document is made of

- `items`, `pages`, `design` and `buyer` are JSON on the `proposals` row, so a save is one
  statement. [document.schema.ts](../src/proposals/document.schema.ts) (Zod) checks all of it on
  every save: 13 block types, at most 200 items, 40 pages and 40 blocks a page.
- **Images** are file keys from Media ([cover-studio-and-media-plan.md](cover-studio-and-media-plan.md) §4).
  A save checks each newly added key is one of the company's own images. Responses carry 15-minute links
  in `document.files`.
- **Seal and signature** come from Organisation only.
- New proposals start from [starter-pages.ts](../src/proposals/starter-pages.ts).

## 4. Money and GST

[pricing.ts](../src/proposals/pricing.ts), copied as is to the frontend for the live preview. Keep the two the same.

- Prices exclude GST. Whole paise in BigInt, rounded half-up at each step: gross, discount,
  taxable, tax. Totals are sums of the rounded lines.
- **No GSTIN on the organisation:** no GST.
- **Same state, or buyer's state not set:** CGST + SGST, each half the rate, always equal.
- **Another state:** IGST.
- Items are one-time, monthly, quarterly or yearly. The document shows one-off and repeating
  amounts separately. `value_total` (the list) is the one-off part plus **one period** of each
  repeating item, GST included.

## 5. Numbers and files

- `INF-2026-0007`: the organisation's prefix, the year the financial year starts (April, Indian
  time), then a counter shared by quotes and proposals. Without a prefix, the company name's initials.
- The counter row (`proposal_numbers`) is raised in the same statement as the insert.
- Replacing the organisation's logo keeps the old file if a sent version printed it.

## 6. Who can do what

| Permission | Manager | Staff | Allows |
|---|---|---|---|
| `proposals` | yes | yes | Open the menu |
| `proposals.create` | yes | yes | Create, edit, duplicate, delete drafts, upload images |
| `proposals.send` | yes | no | Send, revise, mark accepted or declined |
| `proposals.archive` | yes | no | Archive and restore |

These are defaults; the Owner changes them in Users › Roles. Managers and Staff see only what
they **created or are assigned**; anything else answers 404. Only the Owner assigns. The customer
picker shows clients only to people with the Clients menu, and companies likewise.

## 7. API (`/api/v1`)

| Method | Path | Needs |
|---|---|---|
| GET | `/proposals?q&status&kind&page&pageSize` | menu |
| POST | `/proposals` `{kind, clientId \| companyId \| dealId}` | create |
| GET | `/proposals/customers?q` | create |
| GET | `/proposals/people` | Owner |
| POST | `/proposals/images` (older upload address; use `/media`) | create |
| GET | `/proposals/:id`, `/proposals/:id/versions/:no` | menu |
| PUT | `/proposals/:id` (the whole document, with `revision`) | create |
| POST | `/proposals/:id/status` `{status, revision}` | send |
| POST | `/proposals/:id/duplicate` | create |
| PATCH | `/proposals/:id/archive` `{archived}` | archive |
| PATCH | `/proposals/:id/owner` `{ownerId}` | Owner |
| DELETE | `/proposals/:id` | create |
| GET | `/crm/deals/:id/proposals` | menu and Pipeline |

`revision` goes up on every change. A save or status change made from an older one answers 409,
so two windows never overwrite each other.

## 8. Frontend (`src/proposals`)

- The studio has three tabs: **Cover** (a free canvas, `editor/CoverCanvas.tsx`), **Content** (pages and blocks;
  items are edited inside the price blocks, which all share them) and **Media**. See
  [cover-studio-and-media-plan.md](cover-studio-and-media-plan.md).
- `editor/useProposalDraft.ts`: autosave 0.8 s after the last change, one save at a time, undo and
  redo, and saving before you leave the page.
- `document/DocumentView.tsx`: the one renderer, for the preview, the sent page and print.
- `document/usePrintDocument.tsx`: prints only the document. A quote runs over as many sheets as it
  needs; a proposal page that overflows A4 blocks Print and Send.

## 9. Tests

- `src/proposals/proposals.spec.ts`: pricing, validation, rules, GSTIN.
- `test/proposals.e2e-spec.ts`: numbering, visibility, versions, deal history.
- `test/proposals-http.e2e-spec.ts`: routes and roles.

## 10. Later

Internal approval, a private client link, online acceptance, templates and a price book,
and converting to an invoice.
