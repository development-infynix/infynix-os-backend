# Proposals & quotes plan (multitenant)

> **Status: planned, not built** (30 Dec 2026). This is the design for porting the
> `agency_os` proposals slice into infynix-os: one company per tenant, Postgres RLS
> through `TenantDb`, roles owner / manager / staff, menu grants, and the frontend
> design system in `frontend/DESIGN.md`.

## 1. What it does

A company writes a branded, priced document for a client or company — a **proposal** or
a **quote** — gets it approved internally, sends a private link to the client, and records
the client's electronic acceptance.

The document is a set of ordered pages made of typed blocks (hero, text, bullet lists,
steps, key/value tables, price boxes, pricing tables, bank details, images). Line items
carry the money; blocks print it. A signed document is frozen into an immutable version
so a proposal sent in March still renders as the client saw it after the price book changes
in April.

## 2. Decisions

1. **One entity.** "Proposals & Quotes" is one `proposals` table with a `kind`
   (`proposal | quote`), as it is in Agency OS. A quote is not a second module.
2. **Snapshot is the document.** The editor, the public share page and PDF all render
   `DocumentSnapshot` (meta + pages + blocks + line items + brand). A version freezes it
   with a checksum. Never render a sent proposal from live page/line-item rows — Agency OS
   does that and a sent proposal can change under the client's feet.
3. **Tenant-scoped numbering.** Agency OS uses a global `NumberSequence` key; here the
   counter is `(tenant_id, year)` and the code is unique within a company, prefixed from
   `organisationSettings.docPrefix` (`INF-2026-0007`). Allocate it in the same transaction
   as the proposal.
4. **Money in integers.** Minor units, `qtyHundredths`, `discountBps`, `taxBps`; round each
   step before the next so visible lines add up to the visible total. Currency defaults to
   `INR`; tax mode comes from `organisationSettings.gstin`/`stateCode` (CGST/SGST/IGST can
   follow in phase 2). `formatMoney` must support INR plus AED/USD/GBP/EUR/SAR.
5. **Assets are keys, not URLs.** Store logo/cover/signature file keys in the snapshot;
   resolve 15-minute signed links at render time, as `OrganisationService` does. Agency OS
   stores URLs, which expire or go stale.
6. **Acceptance has limited side effects in v1.** Record the signature, set `ACCEPTED`,
   write the log/activity, and mark a linked deal `won`. Do **not** auto-create an invoice
   or project yet — those pages are still placeholders in this app.
7. **PDF is a later decision.** v1 is a print-only route with `@media print` and the same
   renderer. If downloadable files are required, add a small render worker that saves a PDF
   key to `FILES_DISK`; do not duplicate the renderer.

## 3. Inspiration: what Agency OS already built

- `Proposal`, `ProposalPage`, `ProposalLineItem`, `ProposalVersion`, `Approval`, `Comment`,
  `ShareLink`, `ShareView`, `Acceptance`, `ProposalTemplate`, `PriceItem`, `Package`,
  `BrandProfile`, `NumberSequence`.
- `lib/pricing.ts`: `lineTotals`, `summarise` (one-off, monthly equivalent, annualised
  value), `summariseGroup`, `lineItemGroups`, `auditPricingGroups` (orphan, double-counted
  and empty price groups), `formatCurrency`.
- `lib/proposal-transitions.ts`: explicit state machine and role gates. Acceptance used to
  be reachable from any status by a member; the extracted rules fixed that.
- `document/types.ts` + `document/snapshot.ts`: the self-contained snapshot and its
  checksum. `blocks/schema.ts`: zod union of ~19 block types, including `twoColumn`.
- `server/actions/proposals.ts`: create from client/brand, duplicate, archive, delete draft
  only, per-year code allocation in a transaction.
- `server/actions/approvals.ts`: freeze v1, request review; nobody approves their own work.
- `server/actions/share-links.ts`: hashed token shown once; status becomes `SENT`.
- `server/actions/public-proposal.ts`: anonymous read with IP rate limit, view marking,
  webhook/notification, signature capture with verbatim consent and hashed IP/UA.
- `server/actions/proposal-status.ts`: acceptance atomically marks the client WON, creates
  a project and a draft invoice. Only the first and last of those apply here (see §2.6).

## 4. Data model (Drizzle, all in `src/db/schema.ts`)

Every table uses `pgTable.withRLS`, a `tenant_id` column, `tenantIsolation(t.tenantId)`
and a hand-written migration with RLS, policy, GRANTs and composite FKs, following
`reports`/`payments`. Repositories do not add tenant `WHERE` clauses; `TenantDb.run` does it.

### `proposals`
`id`, `tenantId`, `code`, `kind`, `title`, `clientId?`, `companyId?`, `dealId?`,
`ownerId`, cover meta (`clientName`, `clientSubtitle`, `tagline`, `featuredBadge`,
`preparedFor`, `website`, `accentColor`, `logoKey?`, `coverKey?`), `currency`,
`taxMode`, `status`, `depositRequired`, `depositPctBps`, `valueOneOffMinor`,
`valueRecurringMinor`, `valueTotalMinor`, `currentVersionNo`, `validUntil`, `sentAt`,
`firstViewedAt`, `lastViewedAt`, `decidedAt`, `archivedAt`, timestamps.

Constraints: unique `(tenant_id, code)`; composite FKs to `(tenants.id, clients.id)`,
`companies`, `crm_deals` and `users`; indexes `(tenant_id, status, created_at)`,
`(tenant_id, client_id)`, `(tenant_id, deal_id)`; check for accent hex, kind and status.

### `proposal_pages`
`tenantId`, `proposalId`, `presetKey?`, `title`, `position`, `visible`, `layoutMode`
(`flow | free`), `blocks jsonb`, timestamps. Composite FK to proposals.

### `proposal_line_items`
`tenantId`, `proposalId`, `priceItemId?`, `name`, `description`, `groupLabel`,
`qtyHundredths`, `unitPriceMinor`, `discountBps`, `taxBps`, `recurrence`, `position`.
`groupLabel` joins items to `priceBox`/`pricingTable` blocks.

### `proposal_versions`
`tenantId`, `proposalId`, `versionNo`, `label`, `snapshot jsonb`, `checksum`,
`valueTotalMinor`, `pdfKey?`, `createdBy`, `createdAt`. Unique
`(tenant_id, proposal_id, version_no)`. Snapshot is never edited.

### Workflow tables
- `proposal_approvals`: version, requester, approver?, status (`pending | approved |
  rejected`), request/decision notes, timestamps. Unique pending request per proposal.
- `proposal_share_links`: token hash + prefix, recipient email, passcode hash?,
  `allowDownload`, `expiresAt`, `revokedAt`, createdBy.
- `proposal_share_views`: session key, IP hash, user agent, `dwellMs`, `pageDwell jsonb`;
  unique `(link_id, session_key)`.
- `proposal_acceptances`: decision, signer name/email/title, signature key or data,
  `consentText` stored verbatim, note, IP hash, user agent, decidedAt.
- `proposal_templates`: name, category, snapshot, usageCount, archived.
- `proposal_logs`: action (`created`, `edited`, `status`, `approval`, `shared`, `viewed`,
  `accepted`, `archived`), actor, details jsonb, createdAt — the `report_logs` pattern.
- `proposal_number_sequences`: `(tenant_id, year)` PK, `value`.
- Optional phase 2: `proposal_comments`, `proposal_price_items`.

## 5. Roles and permissions

Reuse [access-model.md](access-model.md), [role-permissions.md](role-permissions.md)
and [userauth.md](userauth.md).

| | Owner | Manager | Staff |
|---|---|---|---|
| Use Proposals menu | always | with `proposals` grant | with `proposals` grant |
| Create / edit / duplicate | yes | `proposals.create` | `proposals.create` |
| Request internal approval | yes | yes | yes |
| Approve (not own work) | yes | `proposals.approve` | no |
| Send share link | yes | `proposals.send` | no |
| Archive | yes | `proposals.archive` | no |
| Record acceptance | yes | with link token | no |
| Manage templates / price book | yes | `proposals.templates` | no |

New `access_items` (menu + actions) seeded by migration; add defaults to
`DEFAULT_ROLE_ACTIONS` in `src/access/permissions.ts` and backfill existing companies.
`ProposalsPolicy` mirrors `PaymentPolicy`: owner always; other roles need every key.

## 6. Rules

### Statuses and transitions
`draft → in_review → approved → sent → viewed → accepted | declined | expired | archived`.
`accepted` can only be archived; `archived` is terminal; `declined`/`expired` can return to
`draft`. Transitions are checked in a pure, tested `proposal-transitions.ts`, and the role
gate is applied in the service for acceptance/archive/approval.

### Pricing
Port `pricing.ts` unchanged in arithmetic. Validate item counts (1–200), text lengths
(1–5000), qty > 0, bps ranges 0–10000, group names ≤ 100 chars. Recompute cached totals on
every item write and run `auditPricingGroups` on every edit; surface orphan/double/empty
warnings in the editor, not just at export.

### Blocks and autosave
Pages are saved whole; every write is validated with the block zod union (a rejected save
is recoverable, corrupt JSON is not). `layoutMode` is saved with the blocks on the same
row. Editor autosaves dirty pages after ~700 ms, keeps bounded undo/redo (30 steps), and
blocks print while any A4 page overflows.

### Approval
Freeze a version if none exists, then create a pending approval and set `in_review`.
Approver must not be the owner or requester (the Agency OS fix — an admin cannot approve
their own proposal; reassign ownership first). Approve → `approved`; reject → `draft`.

### Share links
Token is random; store sha256 and a short prefix only; show the raw token once. Optional
recipient email, passcode hash, expiry (days) and `allowDownload`. Revoking is permanent.
Creating a link on a draft/approved proposal sets `sent` and `sentAt`. A new version does
not rewrite an existing link — links point at one frozen version.

### Public read and view tracking
`@Public()` controller, rate-limit by client address (not token — per-token limits are
useless for guessing), check revoke/expiry/passcode, then resolve `tokenHash` on the
**owner** connection to get `tenantId` and do all document reads inside
`TenantDb.run(tenantId, ...)`. Mark `viewed` from `sent`/`draft`/`approved`, set
first/last view, record dwell and per-page dwell. For v1, log the view; no webhook module
exists yet.

### Acceptance
Require signer name (2+ chars), email, title, optional signature; store the exact consent
sentence. In one tenant transaction: insert acceptance, set proposal `accepted`/`decidedAt`,
write a log, and if `dealId` is linked and the deal is open, move it to `won` using the same
guards as `CrmService.setStatus` (an open follow-up blocks; a closed deal must be reopened
first). A second acceptance returns 409. Revoke/expiry/token errors return 400 or 404;
do not leak which proposals exist.

## 7. API

```
GET    /proposals                         list: q,status,kind,clientId,sort,page
POST   /proposals                         create (client/company/deal/template)
GET    /proposals/:id                     detail: pages, items, versions, links, logs
PATCH  /proposals/:id                     cover/meta
DELETE /proposals/:id                     draft only; owner otherwise archives
POST   /proposals/:id/duplicate
PATCH  /proposals/:id/status              validated transition
POST   /proposals/:id/approvals           request review
PATCH  /proposals/approvals/:id           approve/reject
POST   /proposals/:id/pages               add page from preset
PATCH  /proposals/:id/pages/:pageId       save blocks + layoutMode
PATCH  /proposals/:id/line-items          bulk add/update/remove
POST   /proposals/:id/share-links         create link, status -> sent
GET    /proposals/:id/analytics           views and dwell
GET/POST/DELETE /proposals/templates...
GET    /public/proposals/:token           frozen snapshot (rate-limited)
POST   /public/proposals/:token/accept
GET    /public/proposals/:token/pdf       print/PDF route
```
DTOs with `class-validator`; the global `ValidationPipe` already whitelists and rejects
unknown fields. `@Can(ProposalsPolicy, key)` on every route, `@CurrentActor()` for tenant
and user.

## 8. Backend layout

```
src/proposals/
  proposals.module.ts          TenancyModule, AccessModule, CrmModule, OrganisationModule
  proposals.controller.ts      authenticated routes
  public-shares.controller.ts  @Public token routes
  proposals.service.ts         orchestration, one TenantDb.run per operation
  proposals.repository.ts      SQL only, no tenant filters
  pricing.ts                   pure arithmetic + group audit
  proposal-transitions.ts      pure state machine
  document-snapshot.ts         build/validate/checksum
  share-token.ts               generate/hash/verify
  dto/                         create, update, page, line-item, status, approval, share, accept
```

## 9. Frontend

- `src/lib/proposals.ts` — queryOptions and mutations, like `src/lib/payments.ts`.
- `src/proposals/pages/ProposalsPage.tsx` — list with status chips, filters, value column;
  Kanban view later.
- `src/proposals/pages/ProposalEditorPage.tsx` — Content / Pricing / Design tabs, local
  snapshot, debounced save, undo/redo, overflow guard.
- `src/proposals/components/` — `ProposalDocument` (pure renderer), block editor/registry,
  `PricingPanel`, `DesignPanel`, `ShareLinkDialog`, `ApprovalDialog`, `AcceptanceForm`.
- `src/proposals/blocks/` — port schema/registry/presets/render from Agency OS. Start with
  hero, richText, bulletList, cardGrid, steps, keyValueTable, callout, priceBox,
  pricingTable, bankDetails, image, divider, closingStatement; add the rest later.
- Routes: `src/routes/_authed/proposals.tsx` (guarded by `requireAccess(..., 'proposals')`)
  and a public route for `/p/$token`. Add `proposals` to `Sidebar.tsx` `NavPath`/`MAIN_NAV`.

## 10. Integration with existing modules

- **Clients / Companies** — proposal references them by `(tenant_id, id)`; cover fields
  pre-fill from the chosen record. Use the existing selection dialogs.
- **CRM** — a proposal may reference a deal. Acceptance moves that deal to `won`; no
  separate `leadStage` as Agency OS has.
- **Organisation** — name, logo, docPrefix, GSTIN/state feed the cover and tax line.
- **Payments** — deposit fields and accepted proposals can seed payment rules later.
- **Invoices / Projects / Media** — placeholders; no writes in v1.

## 11. Deliberately not ported (yet)

AI drafting and RFP import, competitor research, WhatsApp, comments at block level, public
proposal analytics dashboard beyond raw dwell, webhooks/notifications, e-signature
certificate PDF, price book packages, and automatic invoice/project creation.

## 12. Build order

1. Schema, migration, access items, module skeleton, list/create/detail.
2. Block union + presets, snapshot builder, editor autosave, pricing and group audit.
3. Versions/checksum, approvals, share links, public read, view tracking, print/PDF.
4. E-signature, acceptance, atomic deal `won`, logs/activity.
5. Templates, price book, AI drafting/RFP import, comments, webhooks, invoices/projects.

## 13. Verification

- Unit tests: pricing arithmetic and group audit, transitions, snapshot checksum, block
  validation, token hashing and expiry. Port Agency OS's `pricing.test.ts`,
  `proposal-transitions.test.ts` and `approval-rules.test.ts` where they apply.
- E2E: create → edit → approve → share → view → accept; verify tenant A cannot read tenant
  B's proposal by id or token; verify a sent link still renders v1 after live edits.
- Checks: `pnpm tsc --noEmit`, lint, `pnpm test`, and a manual print preview at A4.
