# Organisation settings (Admin › Manage)

The company's own profile: name, registrations, address, banking, branding and
invoice defaults, set once per company and used by the app, Invoices and
Payments. Item planned 23 Dec 2026.

- **Status:** first cut built 23 Dec 2026 (see "First cut" below); the rest of this plan is still to come, field by field as the owner asks.
- **Where:** Admin › Users › **Manage** (the Roles tab renamed). The Owner card is replaced by an **Organisation** card that opens the Organisation settings drawer; Manager and Staff keep their permission cards, each with its own look.
- **Related:** [role-permissions.md](role-permissions.md), [clients-module.md](clients-module.md), [pipeline-todo.md](pipeline-todo.md)

---

## First cut (built)

Only these fields, by the owner's choice; more come later.

| Field | Rule |
|---|---|
| Organisation name | Required, ≤120. It *is* `tenants.name` (renamed there, not copied). |
| GSTIN | Optional. 15 characters, the GSTN shape, starts with the chosen state's code, and its check character must match. Stored upper-case. |
| Document prefix | Optional. 2–6 capital letters or digits, starting with a letter (like `INF`), stored without the hyphen; numbers read `INF-0001` for invoices, receipts and payments. Only needs to be unique within the company, so no global index. Replaces the earlier "invoice slug" (public-link) idea. The drawer suggests one from the name (initials, or the first three letters). |
| Logo | PNG, JPEG, WebP or SVG, ≤512 KB. An SVG is stored as-is but refused if it has scripts, event handlers, embedded pages, DOCTYPE/entities or links to other sites (`svgProblem`); the app shows logos only in `<img>`, and links download rather than display. Stored at `tenants/<id>/organisation/logo-<uuid>.<ext>`; served by 15-minute signed links; the old file is deleted on replace/remove. Uploads straight away, apart from Save. |
| Address | Optional, ≤500. |
| PIN code | Optional, 6 digits. |
| State | Any Indian state or UT by GST code, default Kerala (32). Country is India. |

- **Table:** `organisation_settings` (one row per company, RLS, created on first save; tenant role has SELECT, INSERT, UPDATE).
- **API (Owner only, `TenantPolicy.administer`):** `GET /organisation`, `PATCH /organisation` (whole profile), `POST /organisation/logo` (multipart `file`), `DELETE /organisation/logo`.
- **Code:** `src/organisation/` (rules + spec, repository, service, controller); frontend `lib/organisation.ts`, `admin/components/OrganisationDrawer.tsx`, cards in `RolesPanel.tsx`.

---

## 1. What changes in Admin

- The **Roles** tab is renamed **Manage**.
- **Users** tab stays as it is.
- **Manage** tab shows the three cards: **Owner**, Manager, Staff.
  - Manager and Staff cards open the existing permission drawer.
  - **Owner card is different:** clicking it opens the **Organisation settings**
    drawer (or page section) instead of a permission list. The Owner still
    holds every permission and that is stated at the top of the drawer; the
    permission list itself is not editable, as today.
- Owner only (`TenantPolicy.administer`), same as the rest of Admin.

---

## 2. Scope: India, Kerala only

This app is for companies in Kerala, so several fields are fixed and cannot be
typed wrong:

| Field | Value |
|---|---|
| Country | India (fixed) |
| State | Kerala — GST state code `32` (fixed) |
| Timezone | Asia/Kolkata (fixed; still the single source shared with Reports) |
| Currency | INR (fixed; ₹, Indian grouping) |
| Date format | DD/MM/YYYY |
| Financial year | 1 April – 31 March |

District is a dropdown of Kerala's 14 districts; PIN code is 6 digits
(67xxxx–69xxxx); GSTIN must be 15 characters starting with `32` when given.

---

## 3. Fields

### Identity

| # | Field | Notes |
|---|---|---|
| 1 | Legal name | as on GST/registration; required |
| 2 | Display / trade name | optional; defaults to legal name |
| 3 | Business type | Proprietorship / Partnership / LLP / Pvt Ltd / Ltd / Other |
| 4 | **Org slug** | unique, URL-safe (`a-z`, `0-9`, `-`, 3–32 chars). Used in public links (`/i/<slug>/INV-2026-0001`) and PDF filenames; locked after the first invoice is issued; must not be an app route word (`api`, `admin`, `login`, `invoices`, …) |
| 5 | Logo | square + horizontal, PNG/SVG transparent, ≤ 512 KB / ~1024 px wide; optional |
| 6 | Tagline | optional |
| 7 | Brand colour(s) | optional; invoice accents |

### Registrations

| # | Field | Notes |
|---|---|---|
| 8 | GSTIN | optional if unregistered; 15 chars, starts with `32` |
| 9 | Composition scheme | yes/no |
| 10 | PAN | 10 chars |
| 11 | CIN | if company; optional |
| 12 | Udyam / MSME number | optional |
| 13 | Kerala trade licence / local body licence no. | optional |

### Address & contact

| # | Field | Notes |
|---|---|---|
| 14 | Registered address line 1, line 2 | |
| 15 | District | Kerala's 14 districts |
| 16 | City / town | text |
| 17 | PIN code | 6 digits, Kerala range 67xxxx–69xxxx |
| 18 | Local body / municipality | optional |
| 19 | Billing address | optional; "same as registered" toggle |
| 20 | Primary phone | required |
| 21 | Support email | required |
| 22 | Billing email | optional |
| 23 | Website | optional |

### Banking & payments

| # | Field | Notes |
|---|---|---|
| 24 | Bank name | |
| 25 | Account holder name | |
| 26 | Account number | |
| 27 | IFSC | 11 chars |
| 28 | Branch | optional |
| 29 | UPI ID | optional |
| 30 | Payment note / instructions | optional |

Razorpay API keys are **not** in org settings: they stay in a secrets store/env
per company when the payments module needs them.

### Invoice & document defaults

| # | Field | Notes |
|---|---|---|
| 31 | Invoice series prefix + next number | e.g. `INV-2026-` + `0001`; prefix may default from the slug |
| 32 | Receipt series prefix + next number | e.g. `RCPT-` |
| 33 | Default due days / payment terms | e.g. Net 15 |
| 34 | Default invoice notes | |
| 35 | Terms & conditions footer | |
| 36 | Authorised signatory name | |
| 37 | Signatory designation | |
| 38 | Signature image | PNG transparent |
| 39 | Company seal image | round stamp PNG transparent, placed over/beside the signature |

> **Built differently (30 Dec 2026):** seals and signatures are lists, each image with a title, in `organisation_images`. See organisation-module.md §4a.

### Later (not in first cut)

- Multiple branches / GST offices, quotation and PO numbering, social links,
  light/dark logo variants, digital signature certificate (DSC).

---

## 4. Data model

- New table **`organisation_settings`**: one row per company
  (`tenant_id` unique FK, RLS `tenant_isolation` like the other company tables).
  `tenants.name` stays the canonical workspace name and is kept in sync with
  the legal/display name.
- Store the slug as its own column with a **global unique index**
  (case-insensitive) — it is used in public URLs, so it must be unique across
  all companies, not per company. Uniqueness is checked by the API and backed
  by the index.
- Uploads (logo square, logo horizontal, signature, seal) follow the existing
  storage pattern (`FILES_DISK`, tenant-prefixed key, **signed URLs only**).
  Only the storage key and metadata live in the table; the browser never sees a
  public URL.
- Address kept as columns (line1, line2, city, district, pin, country/state
  fixed) rather than JSON so validation and later invoice PDF generation can
  trust it.
- An **audit entry** for profile changes (who, when, which field) — later, or
  reuse the report-logs idea.

---

## 5. API

| Method | Path | Who | Notes |
|---|---|---|---|
| `GET` | `/api/v1/organisation` | Owner | settings + asset metadata (links signed per request) |
| `PATCH` | `/api/v1/organisation` | Owner | fields; validates GSTIN/PAN/IFSC/PIN/slug |
| `POST` | `/api/v1/organisation/assets/:kind` | Owner | upload logo-square / logo-horizontal / signature / seal (`kind` fixed list) |
| `DELETE` | `/api/v1/organisation/assets/:kind` | Owner | remove an asset |

- Slug availability check (`GET /api/v1/organisation/slug?q=...`) for the form.
- Slug refused once invoices exist (plain 409 message), or keep old-links working
  when the Invoices module lands.
- All routes are Owner-only through `TenantPolicy.administer`.

---

## 6. UI (Admin › Manage › Owner)

- Owner card reads "Organisation settings · Kerala" and opens the drawer.
- Drawer sections mirror section 3: Identity, Registrations, Address, Banking,
  Invoice defaults, Branding (logo/seal/signature upload previews).
- Fixed values (India, Kerala, Asia/Kolkata, INR, DD/MM/YYYY, April FY) shown as
  read-only badges, not inputs.
- Slug field auto-suggests from the legal/display name, shows availability and
  is disabled once locked.
- Save / Reset in a pinned footer, like the role drawer. Reset returns to the
  last saved values.

---

## 7. Tests

- **Unit:** validation (GSTIN `32` prefix, PAN, IFSC, Kerala PIN, slug format and
  reserved words); slug uniqueness check.
- **e2e:** Owner reads/updates settings; Manager/Staff get 403; asset upload
  kind whitelist; slug conflict 409; RLS keeps another company's settings and
  assets invisible.
- Live check: Admin › Manage › Owner on infynixos.pages.dev.

---

## 8. Decisions

| # | Decision |
|---|---|
| O1 | Admin tab renamed **Manage**; Owner card opens organisation settings instead of permissions. |
| O2 | App is Kerala-only: country, state (code `32`), timezone, currency, date format and FY are fixed constants. |
| O3 | Org **slug** is required and globally unique; it is the public identifier for invoice/payment links. |
| O4 | Logo (square + horizontal), signature and company seal are separate stored assets, served as signed URLs. |
| O5 | Payment gateway keys are secrets, never org settings. |
| O6 | Razorpay/payment, invoice numbering use and PDF templates are consumed by those modules later; first cut only stores and validates the profile. |
