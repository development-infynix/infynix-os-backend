# Proposal & Document Studio — feature-by-feature gap (Agency OS → Infynix OS)

**Purpose:** handoff spec for the agent implementing the Proposal & Document Studio in Infynix OS. It lists, one by one, what Agency OS has and what Infynix OS currently lacks, with exact source locations so each item can be read, ported, or consciously skipped.

**Sources (read-only reference):**
- `agency_os/agency-os-frontend` — Next.js 15 app (43 pages, 51 server action modules, 53 Prisma models). Paths below are relative to this folder.
- `agency_os/agency-os-backend` — NestJS 11 multi-tenant API. Only clients + invoices are ported there; proposals still live in the Next app.

**Target:** `infynixos/infynix-os-frontend` (React 19 + Vite 8 + TanStack Router/Query, `DESIGN.md`) and `infynixos/infynix-os-backend` (NestJS 12 + Fastify 5 + Drizzle ORM + Postgres RLS via `TenantDb.run`, roles `owner`/`manager`/`staff`, 131 endpoints, S3 file storage).

**Current Infynix OS status for this entire area:** nothing implemented. `infynixos/infynix-os-backend/docs/proposals-and-quotes-plan.md` is marked "Status: planned, not built" (30 Dec 2026). `/invoices` and `/media` in the frontend are empty placeholder routes. Organisation settings (`organisation_settings`, `organisation_images`, GSTIN, `doc_prefix`, logo/seals/signatures) and the role-permission catalogue are already built and are the natural foundation.

**How to read each item:** `What Agency OS has` → `Where` → `Infynix OS today` → `Porting note`. Where the existing Infynix OS plan deliberately diverges from Agency OS, that is called out explicitly so you can follow the agreed plan rather than blindly copy.

---

## 0. Summary index

| # | Feature | Infynix OS today |
|---|---|---|
| 1 | Proposal record, cover/branding metadata & numbering | Missing (plan only) |
| 2 | A4 document model, pages & 22-type block vocabulary | Missing |
| 3 | Block editor: palette, per-block editors, renderers | Missing |
| 4 | Flow vs free-canvas mm positioning, z-order | Missing (plan explicitly drops free-drag) |
| 5 | 10 page presets & default document scaffold | Missing |
| 6 | Three-panel editor (Content / Design / Pricing), autosave, undo/redo | Missing |
| 7 | Live A4 viewport, overflow detection, print/PDF preview | Missing |
| 8 | Line items, pricing math, recurrence & group auditing | Missing (plan has GST variant) |
| 9 | Price book, packages & package items | Missing (listed as "Later") |
| 10 | Proposal list, search, filters, Kanban, saved views, import | Missing |
| 11 | Status state machine & role-gated transitions | Missing |
| 12 | Immutable versions, checksums & history | Missing |
| 13 | Internal approval workflow (no self-approval) | Missing (listed as "Later") |
| 14 | Share links (hashed tokens, expiry, revoke, allowDownload) | Missing (listed as "Later") |
| 15 | Public client-facing proposal view `/p/[token]` | Missing |
| 16 | E-signature acceptance, consent text & certificate | Missing (listed as "Later") |
| 17 | Acceptance cascade (ClientActivity, leadStage, Project, Invoice, Notification) | Missing |
| 18 | View / dwell analytics & engagement tiers | Missing (listed as "Later") |
| 19 | Proposal templates (full-document snapshots) | Missing (listed as "Later") |
| 20 | Reusable library blocks | Missing |
| 21 | AI draft with Claude (slot-safe) | Missing |
| 22 | AI RFP import & structured proposal generation | Missing |
| 23 | Web crawler / scraping (SSRF-guarded) | Missing |
| 24 | AI competitor analysis (SWOT, battlecards, pitch) | Missing |
| 25 | Comments (page/block anchored, resolvable) | Missing |
| 26 | Manual payment receipts & proposal payments panel | Missing (Infynix has separate CRM deal payments) |
| 27 | Scheduling / Cal.com kickoff booking link | Missing |
| 28 | Audit log, webhooks & chat-channel event dispatch | Missing (Infynix has notification triggers/CTEs) |
| 29 | Auth, RBAC & branch/multi-currency scoping | Different model (see item 29) |
| 30 | Supporting UI shell (command palette, branch switcher, PWA, upload) | Partly present |

---

## 1. Proposal record, cover/branding metadata & numbering

**What Agency OS has:** `Proposal` carries `code` (unique), `title`, `clientId`, `ownerId`, `branch`, `currency`, cover/branding fields (`clientName`, `clientSubtitle`, `tagline`, `featuredBadge`, `preparedFor`, `website`, `accentColor`, `logoUrl`, `coverImageUrl`), `requiresApproval`, deposit fields (`depositRequired`, `depositPctBps`, `depositAmountMinor`), derived value fields (`valueOneOffMinor`, `valueRecurringMinor`, `valueTotalMinor`), `validUntil`, and lifecycle timestamps (`sentAt`, `firstViewedAt`, `lastViewedAt`, `decidedAt`, `archivedAt`). Money is integer minor units, percentages in basis points.

**Where:** `prisma/schema.prisma:250-316`; `src/server/actions/proposals.ts` (`createProposal`, `createProposalAndOpen`, `updateProposalMeta`, `duplicateProposal`, `deleteProposal`, `setProposalArchived`); `src/server/proposal-value.ts` (`recalcProposalValue`).

**Infynix OS today:** no `proposals` table, module, or routes.

**Porting note:** Infynix OS already has `organisation_settings` with `gstin`, `doc_prefix`, `address`, `pin_code`, `state_code`, `logo_*`, and `organisation_images` (seals & signatures). The existing plan §0 specifies automatic numbering from `doc_prefix` (`INF-0007` or `INF-2026-0007` — still open), CGST/SGST vs IGST from the customer's state, and branding/seal/signature picked from Organisation rather than uploaded on the proposal. Decide money representation once (plan §0 flags paise `numeric(12,2)` conflict with Payments).

---

## 2. A4 document model & block vocabulary

**What Agency OS has:** 22 typed blocks defined in one Zod discriminated union (`LEAF_DATA`) plus one container (`twoColumn` holding leaf blocks only, one level deep). Every block is `{ id, type, data, layout? }`. Zod `parseBlocks` drops malformed blocks and reports `dropped[]` rather than crashing a proposal; `validateBlocks` rejects bad saves. `blockLayoutSchema` stores `xMm, yMm, wMm, hMm, z` (physical A4 millimetres, 210×297 mm = 794×1123 px).

**Where:** `src/blocks/schema.ts`, `src/blocks/registry.ts`, `src/document/types.ts`, `src/document/snapshot.ts` (`loadProposal`, `loadBrand`, `toSnapshot`, `buildSnapshot`, `snapshotChecksum`).

**Infynix OS today:** missing.

**Porting note:** The existing plan's v1 wants a block builder with cover, text, scope, timeline, pricing, bank details, images, and explicitly drops free-drag `layoutMode: free` (see item 4). Keep the schema's "single source of truth + graceful drop" design; put it in the backend (`src/proposals/`) so both the API and frontend share validation if feasible, or mirror the Zod schema in the frontend as Agency OS does.

Full block-by-block list in **Appendix A**.

---

## 3. Block editor: palette, per-block editors, renderers

**What Agency OS has:**
- Palette derived from `LEAF_DATA` with categories `Headings`, `Text`, `Data`, `Pricing`, `Media`, `Layout`, plus `makeBlock`, `cloneBlock`, `blockSummary`.
- Dedicated editor components and renderers per type (`LEAF_RENDERERS`, `TwoColumnRender`), image upload atom, block icons.
- Actions: add, edit, duplicate, delete, reorder, save-to-library, insert-from-library, page add/duplicate/delete/reorder/visibility toggle.

**Where:** `src/blocks/registry.ts`, `src/blocks/editors.tsx`, `src/blocks/render.tsx`, `src/blocks/editor-atoms.tsx`, `src/blocks/icons.ts`; `src/server/actions/pages.ts` (`savePageBlocks`, `addPage`, `updatePage`, `reorderPages`, `deletePage`, `duplicatePage`).

**Infynix OS today:** missing.

**Porting note:** Existing plan §0 mobile rules: editor as list of block cards, tap to edit in full-screen sheet, desktop editor left + live preview right, mobile Edit/Preview tabs. Recreate with `DESIGN.md` primitives (`Modal`, `DetailPanel`, `Select`, `Button`, `FormField`).

---

## 4. Flow vs free-canvas mm positioning, z-order

**What Agency OS has:** `ProposalPage.layoutMode` = `flow` (document order, default, backwards-compatible) or `free` (each block positioned by `{xMm,yMm,wMm,hMm,z}`), drag/resize in mm with z-order and optional grid overlay, full-bleed allowed via negative/oversize coordinates; editor clamps while dragging.

**Where:** `src/blocks/schema.ts` (`blockLayoutSchema`, `pageLayoutModeSchema`), `src/document/FreeBlockFrame.tsx`, `src/components/CanvasGrid.tsx`, `src/app/(app)/proposals/[id]/edit/DesignPanel.tsx`.

**Infynix OS today:** missing.

**Porting note:** **Intentional divergence** — existing plan §0 "Editing style" explicitly says *"No free-drag canvas: the `layoutMode: free` below is dropped."* Blocks stack top-to-bottom on A4 pages. Do not implement free positioning unless the plan is revised.

---

## 5. Ten page presets & default document scaffold

**What Agency OS has:** 10 structured presets with titles and default blocks, used to build a new proposal's pages:
`intro` ("Intro / Understanding"), `framework` ("Growth Framework"), `feature1` ("E-Commerce Growth Platform"), `feature2` ("Signature Experience"), `foundation` ("Interactive Brand Website"), `content` ("Content Engineering"), `marketing` ("Marketing & SEO"), `governance` ("Governance & Timeline"), `pricing` ("Pricing"), `closing` ("Payment & Closing"). `buildDefaultPages()` creates the initial page set; each `ProposalPage` stores `presetKey`, `title`, `order`, `visible`, `layoutMode`, `blocks`.

**Where:** `src/blocks/presets.ts` (`PAGE_PRESETS`, `PRESET_BY_KEY`, `DEFAULT_PAGE_KEYS`, `buildDefaultPages`).

**Infynix OS today:** missing.

**Porting note:** Port presets as data (easily adapted to Infynix's divisions/services), with a "start from preset/template" option in the new-proposal flow.

---

## 6. Three-panel editor, autosave, undo/redo

**What Agency OS has:** desktop-only editor with three panels — **Content**, **Design**, **Pricing** — plus `DraftWithAiButton` and `SaveTemplateButton`. Debounced autosave of page blocks with undo/redo (`Ctrl+Z` / `Ctrl+Shift+Z`) and `beforeunload` guard. Controls for block duplicate/delete/reorder/save-to-library and page add/duplicate/delete/reorder/visibility toggle.

**Where:** `src/app/(app)/proposals/[id]/edit/` (`page.tsx`, `ProposalEditor.tsx`, `ContentPanel.tsx`, `DesignPanel.tsx`, `PricingPanel.tsx`, `DraftWithAiButton.tsx`, `SaveTemplateButton.tsx`); `src/server/actions/pages.ts`, `src/server/actions/line-items.ts`.

**Infynix OS today:** missing.

**Porting note:** Consider optimistic `version` on `Proposal`/`ProposalPage` (Infynix already uses optimistic concurrency in calendar events) to avoid lost autosaves; sanitise any HTML in `richText`.

---

## 7. Live A4 viewport, overflow detection & print/PDF

**What Agency OS has:** A4 constants (210×297 mm, 794×1123 px), cover page + content pages, scaled viewport with optional mm grid, bottom-margin overflow detection that **blocks Print** when content overflows, and a `pdfcn` React primitive preview + `window.print()` export modal.

**Where:** `src/document/` (`ProposalDocument.tsx`, `primitives.tsx`, `useOverflowDetect.ts`, `types.ts`), `src/components/DocumentViewport.tsx`, `src/components/pdfcn/` (`PdfcnDocument.tsx`, `PdfcnExportModal.tsx`).

**Infynix OS today:** missing.

**Porting note:** Agency OS has **no server-side PDF / Puppeteer** (`/api/health` reports `pdf: "browser-print"`; `RENDER_SECRET` and `PUPPETEER_EXECUTABLE_PATH` are unused). Infynix OS plan §0 item 8 ("clean A4 layout to print or save") matches this browser-print approach. Future server PDF generation would be a separate feature; `ProposalVersion.pdfPath`/`pdfGeneratedAt` exist in Agency OS schema but are unused.

---

## 8. Line items, pricing math, recurrence & group auditing

**What Agency OS has:** `ProposalLineItem` with `name`, `description`, `unit`, `groupLabel`, `qtyHundredths`, `unitPriceMinor`, `discountBps`, `taxBps`, `recurrence` (`ONE_TIME` | `MONTHLY` | etc.), `order`, optional `priceItemId`. `src/lib/pricing.ts` provides `lineTotals`, `summarise`, `summariseGroup`, `lineItemGroups`, `recurrenceSuffix`, `recurrenceLabel`, `auditPricingGroups`, `formatCurrency`, `PERIODS_PER_YEAR`. `priceBox` (`source: "manual" | "group"`) and `pricingTable` (`mode: "summary" | "itemised"`, `includeGroups`, `excludeGroups`, `showTax`, `summaryNotes`) render from the same line items so numbers cannot drift between pages; `auditPricingGroups` flags double-counting / excluded groups. `recalcProposalValue` stores derived one-off/recurring/total values on the proposal.

**Where:** `prisma/schema.prisma:339-362`; `src/lib/pricing.ts`, `src/server/proposal-value.ts`, `src/server/actions/line-items.ts`, `src/blocks/schema.ts` (`priceBox`, `pricingTable`), `src/app/(app)/proposals/[id]/edit/PricingPanel.tsx`.

**Infynix OS today:** missing (Infynix's `payments` use `numeric(12,2)` INR; no proposal line items).

**Porting note:** Existing plan §0 item 4 requires GST split by customer state (CGST/SGST or IGST) and one-off/recurring amounts — a superset of Agency OS's flat `taxBps`. Build the GST calculation into shared pricing math used by both quote form and proposal pricing blocks. Reuse `auditPricingGroups`-style guardrails.

---

## 9. Price book, packages & package items

**What Agency OS has:** `PriceItem` catalogue (SKU, name, description, category, unit, `unitPriceMinor`, `currency`, `taxBps`, `defaultRecurrence`, `isActive`); `Package` + `PackageItem` bundling price items with quantities. `/price-book` UI for create/edit/active-retire/delete; line-item picker in the editor draws from the price book.

**Where:** `prisma/schema.prisma:545-600`; `src/app/(app)/price-book/`, `src/server/actions/price-book.ts`.

**Infynix OS today:** missing (existing plan puts "templates and a price book" under **Later**).

**Porting note:** Add tables (`proposal_price_items`, `proposal_packages`, `proposal_package_items`) inside RLS tenant scope if/when prioritized; no dependency on Organisation other than currency.

---

## 10. Proposal list, search, filters, Kanban, saved views & JSON import

**What Agency OS has:** `/proposals` with list + Kanban views, search by title/client/code, status chips with counts, sort (recent/created/value/client), archived toggle, branch URL filter, saved views dropdown, JSON artifact import (`importArtifactJson` with warnings), AI RFP import entry point, new-proposal creation. Kanban drag/advance enforces role-gated transitions.

**Where:** `src/app/(app)/proposals/` (`page.tsx`, `ProposalKanban.tsx`, `NewProposalButton.tsx`, `ImportButton.tsx`); `src/server/actions/saved-views.ts`, `src/server/actions/import.ts`, `src/lib/import-artifact.ts`.

**Infynix OS today:** missing.

**Porting note:** Existing plan §0 item 1 wants one list for both proposals and quotes (desktop table / mobile cards, like Infynix's `/clients` and `/payments`). Follow Infynix conventions: URL search params + TanStack Query `keepPreviousData`/paginated table + `SearchIllustration`/`Pagination` components.

---

## 11. Status state machine & role-gated transitions

**What Agency OS has:** `ProposalStatus` enum `DRAFT | IN_REVIEW | SENT | VIEWED | ACCEPTED | DECLINED | EXPIRED | ARCHIVED`. Transition map (`TRANSITIONS`) plus `GATED` role requirements: `ACCEPTED` → ADMIN/MANAGER/ACCOUNTANT (because acceptance raises an invoice), `APPROVED` and `ARCHIVED` → ADMIN/MANAGER. `ACCEPTED` is effectively terminal aside from archiving; `DECLINED`/`EXPIRED` can return to `DRAFT`.

**Where:** `src/lib/proposal-transitions.ts` (`TRANSITIONS`, `GATED`, `checkTransition`), `src/server/actions/proposal-status.ts`, `src/server/actions/proposals.ts`.

**Infynix OS today:** missing.

**Porting note:** Adapt roles to `owner`/`manager`/`staff`. Existing plan §0 item 7 lists `Draft → Sent → Accepted / Declined / Expired`; the fuller Agency OS state machine adds `IN_REVIEW`, `APPROVED`, `VIEWED`, `ARCHIVED`. Plan §0 "Still open" notes Won is manual-only and acceptance must never be blocked by an open follow-up.

Full transition matrix in **Appendix B**.

---

## 12. Immutable versions & document history

**What Agency OS has:** `ProposalVersion` stores full immutable snapshots (meta + pages + blocks + line items) with `versionNo`, `label`, `snapshot`, `checksum`, `valueTotalMinor`; `currentVersionNo` on the proposal. Share links, approvals, and acceptances bind to a specific version, so a document sent to a client cannot be silently changed underneath them.

**Where:** `prisma/schema.prisma:363-386`; `src/document/snapshot.ts` (`snapshotChecksum`), `src/server/actions/approvals.ts`, `src/server/actions/share-links.ts`, `src/app/(app)/proposals/[id]/page.tsx`.

**Infynix OS today:** missing (plan §0 item 10 "History — who created, edited, sent or accepted it, and when" is v1).

**Porting note:** Infynix already uses append-only log tables + DB triggers for `crm_deal_logs`, `report_logs`, `payment_rule_logs`. Consider a `proposal_versions` snapshot table plus a `proposal_logs` trigger-backed audit trail in the same style.

---

## 13. Internal approval workflow (no self-approval)

**What Agency OS has:** `Approval` (`PENDING | APPROVED | REJECTED`, `requestNote`, `decisionNote`, requester/approver, timestamps). Requesting approval snapshots a version (with checksum) and moves the proposal to `IN_REVIEW`; decision moves it to `APPROVED` or back to `DRAFT`. **Self-approval is prohibited** for both owner and requester, even for ADMIN. `/approvals` queue shows pending/approved/rejected counters and decision notes.

**Where:** `prisma/schema.prisma:387-407`; `src/server/actions/approvals.ts`, `src/app/(app)/approvals/`, `src/app/(app)/proposals/[id]/RequestApprovalButton.tsx`.

**Infynix OS today:** missing (existing plan lists internal approval under **Later**, and flags that "nobody approves their own work" leaves a one-person company stuck — needs an exception).

---

## 14. Share links

**What Agency OS has:** `ShareLink` binds `proposalId` + `versionId`; raw token generated once and only its SHA-256 `tokenHash` stored (plus `tokenPrefix`, `label`, `recipientEmail`, optional `passcodeHash`, `allowDownload`, `expiresAt`, `revokedAt`). Creating a link advances status to `SENT`; revocation invalidates immediately. `/proposals/[id]/ShareLinkModal.tsx` manages links.

**Where:** `prisma/schema.prisma:428-451`; `src/server/actions/share-links.ts`, `src/lib/ids.ts`, `src/lib/guards.ts`.

**Infynix OS today:** missing (plan lists private client link under **Later**).

**Porting note:** Note Agency OS's `passcodeHash` is issued and detected by `resolvePortalToken().needsPasscode`, but `/portal/[token]` has **no passcode challenge UI/enforcement** — if you implement passcodes, actually enforce them.

---

## 15. Public client-facing proposal view

**What Agency OS has:** `/p/[token]` renders the pinned version's block pages and commercial line items without authentication. Token-only credential, per-IP sliding-window rate limit (30 / 10 min), auto-marks proposal `VIEWED` + `firstViewedAt`/`lastViewedAt`, creates `ShareView` session with hashed IP + user agent, fires `proposal.viewed` webhook/chat alerts, and offers typed/drawn signature acceptance with consent text and Cal.com kickoff booking link.

**Where:** `src/app/p/[token]/page.tsx`, `src/app/p/[token]/AcceptanceModal.tsx`, `src/server/actions/public-proposal.ts` (`getPublicProposal`, `acceptProposalByToken`), `src/lib/rate-limit.ts`, `src/lib/ids.ts`.

**Infynix OS today:** missing (plan lists under **Later**).

**Porting note:** Needs a public (unauthenticated) route outside `_authed.tsx` in TanStack Router, token-hash lookup via owner DB connection (not `TenantDb.run` which requires an actor), IP hashing with a secret pepper, and rate limiting (Infynix currently has none — `@nestjs/throttler` is not registered).

---

## 16. E-signature acceptance, consent & certificate

**What Agency OS has:** `Acceptance` records `decision` (`ACCEPTED | DECLINED`), `signerName`, `signerEmail`, `signerTitle`, `signatureData` (base64 data URL of drawn or typed signature), verbatim `consentText` shown at signing, `note`, hashed IP, user agent, `certificatePdfPath`, `decidedAt`. Binds to proposal + version + share link. Proposal detail displays the acceptance certificate.

**Where:** `prisma/schema.prisma:472-500`; `src/app/p/[token]/AcceptanceModal.tsx`, `src/server/actions/public-proposal.ts`, `src/app/(app)/proposals/[id]/page.tsx`.

**Infynix OS today:** missing (plan lists online acceptance with signature under **Later**; notes the client's acceptance signature is separate from Organisation's seals/signatures).

---

## 17. Acceptance cascade (money / pipeline side effects)

**What Agency OS has:** Accepting a proposal runs in one transaction: writes `ClientActivity` SYSTEM entry, sets client `leadStage = WON`, auto-creates a `Project`, auto-raises an `Invoice` with tax-inclusive totals and sequential number, and creates an in-app `Notification`. This is why `ACCEPTED` is role-gated (item 11).

**Where:** `src/server/actions/proposal-status.ts`, `src/server/actions/public-proposal.ts`.

**Infynix OS today:** missing — Infynix has no projects or invoices tables, and its CRM `crm-statuses.md` rule is that **Won is set by hand only**.

**Porting note:** Existing plan §0 "Still open" explicitly asks whether acceptance should only log in deal history rather than setting Won. Do **not** port the auto-Won/auto-Invoice cascade without an explicit decision. The natural Infynix equivalent is: append to `crm_deal_logs` via trigger + emit notification, and optionally link the proposal to the deal.

---

## 18. View / dwell analytics & engagement tiers

**What Agency OS has:** `ShareView` records `sessionKey`, `ipHash`, `userAgent`, `referrer`, `startedAt`, `lastSeenAt`, `dwellMs`, `pageDwell` JSON (`{ [pageId]: ms }`). `/proposals/[id]/analytics` shows total views, total/avg dwell, HIGH/MEDIUM/LOW engagement tier, page-by-page dwell breakdown, and per-session log.

**Where:** `prisma/schema.prisma:453-471`; `src/server/actions/analytics.ts`, `src/app/(app)/proposals/[id]/analytics/`.

**Infynix OS today:** missing (plan lists view tracking under **Later**).

---

## 19. Proposal templates (full-document snapshots)

**What Agency OS has:** `ProposalTemplate` stores a full `snapshot` (same shape as `ProposalVersion.snapshot`) with name, description, category, thumbnail, archived flag, usage count. Create proposal from template, save current proposal as template, archive/delete (delete gated to ADMIN/MANAGER).

**Where:** `prisma/schema.prisma:523-543`; `src/server/actions/templates.ts`, `src/app/(app)/templates/`, `src/app/(app)/proposals/[id]/edit/SaveTemplateButton.tsx`.

**Infynix OS today:** missing (plan lists templates under **Later**).

**Porting note:** Templates are the lowest-effort way to get "start a proposal from presets" (item 5) — seed 2–3 templates per tenant from the preset builder.

---

## 20. Reusable library blocks

**What Agency OS has:** `LibraryBlock` stores a single block (`blockType`, `data`, name, description, category, tags, usageCount). Save block to library, take/insert into a page, list/search by category/tags, delete.

**Where:** `prisma/schema.prisma:501-521`; `src/server/actions/library.ts`, `src/app/(app)/library/`.

**Infynix OS today:** missing.

---

## 21. AI draft with Claude (slot-safe)

**What Agency OS has:** `DraftWithAiButton` rewrites prose in an existing proposal via Claude (`AI_MODEL = "claude-opus-5"`), streamed with `zodOutputFormat` + cached system prompt (max 400 slots). **Safety model:** `extractSlots` flattens only prose text fields into `{blockId#path}` slots, excluding structural keys and bank fields (`name`, `branch`, `account`, `iban`); `applySlots` writes back with path re-validation and `structuredClone`. `withAiRetry` handles 429/5xx/connection errors with exponential backoff; deterministic local fallback when no API key is configured; `isAiAvailable` gates the UI.

**Where:** `src/lib/ai/` (`client.ts`, `text-slots.ts`, `draft.ts`), `src/server/actions/ai.ts`, `src/app/(app)/proposals/[id]/edit/DraftWithAiButton.tsx`.

**Infynix OS today:** missing (no Anthropic/LLM dependency anywhere).

**Porting note:** Keep the slot-safety pattern (never let an LLM touch bank/GSTIN/pricing/structural fields) if you add AI later. Requires `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`.

---

## 22. AI RFP import & structured proposal generation

**What Agency OS has:** `/proposals/import-rfp` — enter a client URL, paste RFP text or upload a file, choose a strategy preset (`standard`, `growth_retainer`, `luxury_brand`, `tech_build`), parse structured analysis with Claude (`rfpAnalysisSchema`: client identity, exec summary, deliverables, timeline phases, priced line items), edit parsed scope in a studio, then generate a complete 4-page proposal + client + line items in one transaction. Deterministic fallback when Claude is unconfigured.

**Where:** `src/lib/ai/rfp-parser.ts`, `src/server/actions/rfp-ai.ts` (`analyzeRfpAction`, `generateProposalFromRfp`), `src/app/(app)/proposals/import-rfp/`.

**Infynix OS today:** missing.

---

## 23. Web crawler / scraping (SSRF-guarded)

**What Agency OS has:** `crawlWebpageAction` — SSRF guard (`checkPublicHttpUrl` in `src/lib/safe-url.ts`), optional external LibreCrawl `/scrape` markdown service, built-in HTML→markdown fallback (title, meta description, headings/lists/paragraphs, ≤12k chars, ≤15 links, 1-hour `next` cache). Powers RFP import and competitor research.

**Where:** `src/server/actions/crawler.ts`, `src/lib/safe-url.ts`.

**Infynix OS today:** missing.

---

## 24. AI competitor analysis (SWOT & battlecards)

**What Agency OS has:** `/tools/competitor-analysis` — enter client URL + competitor URLs, parallel crawl, Claude synthesis of SWOT (strengths/weaknesses/opportunities/threats), competitor battlecards (strengths, weaknesses, pricing, positioning), pitch strategy, recommended value proposition. Hardcoded demo fallback on failure.

**Where:** `src/server/actions/competitor-analysis.ts`, `src/app/(app)/tools/competitor-analysis/`.

**Infynix OS today:** missing.

---

## 25. Comments (page/block anchored, resolvable)

**What Agency OS has:** `Comment` anchored to `proposalId` + optional `pageId`/`blockId`, with `authorId`, `body`, `resolvedAt`, `resolvedById`.

**Where:** `prisma/schema.prisma:409-426` (model present; no dedicated page/action in the current UI).

**Infynix OS today:** missing.

---

## 26. Manual payment receipts on proposals

**What Agency OS has:** `PaymentReceipt` linked to proposal (and optionally acceptance/invoice), `PaymentsPanel` on proposal detail, `recordManualPayment`, `voidPayment`, `getProposalPaymentReceipts`. Also fires `payment.recorded` webhook/chat alerts.

**Where:** `prisma/schema.prisma` (`PaymentReceipt`), `src/server/actions/payments.ts`, `src/app/(app)/proposals/[id]/PaymentsPanel.tsx`.

**Infynix OS today:** Infynix has its own rich **deal-level payments ledger + recurring payment rules** (`src/payments/`, `/payments`, Excel export) — a different, more developed system. Existing plan §0 "Later" mentions "converting it to an invoice or a payment rule".

**Porting note:** Prefer linking proposals to Infynix's existing payment system rather than duplicating a receipt model.

---

## 27. Scheduling / kickoff booking link

**What Agency OS has:** after e-signature, `AcceptanceModal` offers a prefilled Cal.com kickoff-call link (`CALCOM_BOOKING_LINK`, `CALCOM_USERNAME`, `CALCOM_EVENT_SLUG`) built by `buildKickoffBookingUrl`.

**Where:** `src/server/actions/scheduling.ts`, `src/app/p/[token]/AcceptanceModal.tsx`.

**Infynix OS today:** missing.

---

## 28. Audit log, webhooks & chat-channel event dispatch

**What Agency OS has:** append-only `AuditLogEntry` (~70 `AuditAction` values); HMAC-SHA256 signed outbound webhooks (`X-Infynix-Signature: t=...,v1=...`, up to 3 retries, 50-entry delivery log) for `proposal.created`, `proposal.viewed`, `proposal.accepted`, `proposal.declined`, `payment.recorded`, `client.created`, `ping`; Slack Block Kit / Teams MessageCard / Discord Embed / custom HTTP channels with event subscriptions and test ping; `Notification` inbox with 30s polling.

**Where:** `src/lib/audit.ts`, `src/lib/webhooks/dispatcher.ts`, `src/lib/notifications/channels.ts`, `src/server/actions/{webhooks,integrations,notifications}.ts`, `src/app/(app)/settings/{webhooks,integrations}/`.

**Infynix OS today:** has its own `notifications` table + 13 switches + SQL CTE/trigger-based inserts and `NotificationsBell`/`NotificationsDrawer`, but **no outbound webhooks** and no chat-channel integrations.

**Porting note:** Emit proposal events through Infynix's existing notification SQL/trigger conventions; external webhooks are a separate platform feature.

---

## 29. Auth, RBAC & branch / multi-currency scoping

**What Agency OS has:** NextAuth v5 JWT sessions, roles `ADMIN | MANAGER | MEMBER | ACCOUNTANT`, guards re-reading live `AgencyMember` role, `canAccessProposal` (ADMIN/MANAGER all, MEMBER own, no self-approval), `proposalScopeWhere`, proposal transition role gates, and branch scoping `AE` (AED), `IN` (INR), `GB` (GBP), `GLOBAL` (USD), `ALL` with `?branch=` carried across nav.

**Where:** `src/auth.ts`, `src/auth.config.ts`, `src/middleware.ts`, `src/lib/guards.ts`, `src/lib/branch.ts`, `src/lib/proposal-transitions.ts`, `src/components/BranchSwitcher.tsx`.

**Infynix OS today:** cookie sessions (`__Host-sid`), roles `owner | manager | staff` with per-menu/action `role_access`, Postgres RLS via `TenantDb.run`, `CrmPolicy`/`ClientPolicy`/etc., `Organisation` with Indian state codes and INR. **No branch or multi-currency concept.**

**Porting note:** Implement proposals under Infynix's RLS + `@Can(...)` policy pattern (`ProposalPolicy` with `use`/`add`/`send`/`approve`), not Agency OS's `agencyId WHERE` clauses. Existing plan §0 "Still open": whether Managers/Staff see only owned/assigned proposals (Owner sees all) — this matches Infynix's `DealScope` convention.

---

## 30. Supporting UI shell

**What Agency OS has:** global command palette (`⌘K`/`Ctrl+K` `searchEverything`), branch switcher, notification bell (30s polling), theme toggle, PWA manifest + service worker + offline page, `/api/upload` session-gated image upload (10 MB, magic-byte sniffing, JPEG/PNG/WebP/GIF, SVG blocked), `/api/health` posture probe, `local`/`cloudinary` storage driver.

**Where:** `src/components/CommandPalette.tsx`, `BranchSwitcher.tsx`, `NotificationBell.tsx`, `ThemeToggle.tsx`, `src/app/manifest.ts`, `public/sw.js`, `src/app/api/upload/route.ts`, `src/app/api/health/route.ts`, `src/lib/storage.ts`.

**Infynix OS today:** has theme toggle, notification bell/drawer (5-min polling), S3 storage with 15-min signed URLs + SVG sanitization, `DESIGN.md` component library, `/api/v1/health`. **No command palette, no PWA, no branch switcher.**

**Porting note:** Document images (logo, cover, seals, signatures) already have a home in Infynix's Organisation/S3 flow — reuse `apiUpload` and signed URLs rather than porting `/api/upload`.

---

## Appendix A — All 22 block types (Agency OS `src/blocks/schema.ts`)

| # | Type | Key data fields |
|---|---|---|
| 1 | `hero` | `eyebrow`, `heading1`, `heading2` (accent colour), `heading3`, `headingSuffix`, `stacked`, `size`, `showRule` |
| 2 | `richText` | `paragraphs[]`, `italic`, `size`, `maxWidth` |
| 3 | `tagHeading` | `text` |
| 4 | `ribbon` | `text` |
| 5 | `bulletList` | `title`, `items[]`, `size`, `columns` (1–2) |
| 6 | `cardGrid` | `items[{title,desc}]`, `columns` (2–4), `accent` (`left|top|none`) |
| 7 | `statGrid` | `items[{num,label}]`, `columns` (2–4) |
| 8 | `chips` | `label`, `items[]` |
| 9 | `steps` | `title`, `items[{title,desc}]` |
| 10 | `keyValueTable` | `title`, `rows[{label,value}]` |
| 11 | `callout` | `text` |
| 12 | `priceBox` | `label`, `note`, `source` (`manual|group`), `amount`, `group` |
| 13 | `pricingTable` | `title`, `mode` (`summary|itemised`), `showTax`, `includeGroups[]`, `excludeGroups[]`, `summaryNotes`, `note` |
| 14 | `bankDetails` | `title`, `useBrandProfile` (pulls from BrandProfile), `name`, `branch`, `account`, `iban` |
| 15 | `image` | `url`, `caption`, `heightMm`, `fit` (`cover|contain`) |
| 16 | `divider` | `spacingMm`, `line` |
| 17 | `closingStatement` | `line1`, `line2`, `pinBottom` |
| 18 | `mediaRights` | `territory`, `term`, `mediaChannels[]`, `rawAssetsRelease`, `licensingNote` |
| 19 | `podcastStudio` | `episodesCount`, `studioSetup`, `deliverables[]` |
| 20 | `editingAsAService` | `turnaroundSLA`, `monthlyReelQuota`, `colorGradingIncluded`, `revisionPolicy` |
| 21 | `metaGoogleAds` | `monthlyAdBudgetTier`, `campaignObjectives[]`, `pixelCapiSetup` |
| 22 | `twoColumn` | `leftWidthPct`, `gapPx`, `left[]` (leaf blocks), `right[]` (leaf blocks) |

Every block optionally has `layout?: { xMm, yMm, wMm, hMm, z }` (only used in `free` mode, which the Infynix OS plan drops).

---

## Appendix B — Proposal status transition matrix (Agency OS `src/lib/proposal-transitions.ts`)

| From | Allowed to | Role-gated target |
|---|---|---|
| `DRAFT` | `IN_REVIEW`, `SENT`, `ARCHIVED` | `ARCHIVED`: ADMIN/MANAGER |
| `IN_REVIEW` | `APPROVED`, `DRAFT`, `ARCHIVED` | `APPROVED`, `ARCHIVED`: ADMIN/MANAGER |
| `APPROVED` | `SENT`, `DRAFT`, `ARCHIVED` | `ARCHIVED`: ADMIN/MANAGER |
| `SENT` | `VIEWED`, `ACCEPTED`, `DECLINED`, `EXPIRED`, `ARCHIVED` | `ACCEPTED`: ADMIN/MANAGER/ACCOUNTANT; `ARCHIVED`: ADMIN/MANAGER |
| `VIEWED` | `ACCEPTED`, `DECLINED`, `EXPIRED`, `ARCHIVED` | same as above |
| `ACCEPTED` | `ARCHIVED` | `ARCHIVED`: ADMIN/MANAGER |
| `DECLINED` | `DRAFT`, `ARCHIVED` | `ARCHIVED`: ADMIN/MANAGER |
| `EXPIRED` | `DRAFT`, `ARCHIVED` | `ARCHIVED`: ADMIN/MANAGER |
| `ARCHIVED` | *(terminal)* | — |

---

## Appendix C — Env vars / integrations used by this feature set in Agency OS

| Var | Used for |
|---|---|
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | AI draft, RFP parse, competitor analysis |
| `LIBRECRAWL_API_URL` | Optional external web scraping |
| `CALCOM_BOOKING_LINK`, `CALCOM_USERNAME`, `CALCOM_EVENT_SLUG` | Kickoff booking link after acceptance |
| `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL` | Password-reset email (not proposal-specific) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Sliding-window rate limiting (login, reset, share-link) |
| `STORAGE_DRIVER`, `CLOUDINARY_*` | Local / Cloudinary file storage |
| `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_ID`, `OPENWA_SERVER_URL`, `OPENWA_API_KEY` | Chat alerts on proposal events |
| `RENDER_SECRET`, `PUPPETEER_EXECUTABLE_PATH` | **Unused** in current code (browser `window.print()` only) |

---

## Appendix D — Quick source index in `agency_os/agency-os-frontend`

- **Routes:** `src/app/(app)/proposals/**`, `src/app/(app)/approvals/`, `src/app/(app)/templates/`, `src/app/(app)/library/`, `src/app/(app)/price-book/`, `src/app/p/[token]/`, `src/app/portal/[token]/`
- **Block engine:** `src/blocks/*` (`schema.ts`, `registry.ts`, `presets.ts`, `editors.tsx`, `render.tsx`)
- **Document render:** `src/document/*`, `src/components/DocumentViewport.tsx`, `src/components/pdfcn/*`
- **Server actions:** `src/server/actions/{proposals,pages,line-items,proposal-status,approvals,share-links,public-proposal,analytics,templates,library,price-book,saved-views,import,ai,rfp-ai,crawler,competitor-analysis,payments,invoice-payments,scheduling,notifications,webhooks,integrations}.ts`
- **Domain logic:** `src/lib/pricing.ts`, `src/lib/proposal-transitions.ts`, `src/lib/ai/*`, `src/lib/safe-url.ts`, `src/lib/guards.ts`, `src/lib/ids.ts`, `src/lib/rate-limit.ts`, `src/lib/import-artifact.ts`, `src/server/proposal-value.ts`
- **Schema:** `prisma/schema.prisma:250-600`
- **Existing Infynix OS plan:** `infynixos/infynix-os-backend/docs/proposals-and-quotes-plan.md`
