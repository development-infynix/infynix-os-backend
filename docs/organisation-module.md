# Organisation module

The company's own profile: its name, GSTIN, document prefix, logo, address,
PIN code, state, seals and signatures. The owner sets it once in Admin, and other modules read it
later: invoice and receipt numbers, PDFs, payments. The fields still to come
(registrations, banking, invoice defaults) are planned in
**[organisation-plan.md](organisation-plan.md)**.

- **Status:** first cut built on 23 Dec 2026; seals and signatures added on 30 Dec 2026 (§4a).
- **Where:** Admin › Users › **Manage** (the Roles tab was renamed). The **Organisation** card replaces the Owner card and opens the Organisation settings drawer. Manager and Staff keep their permission cards.
- **Who:** the Owner only (`TenantPolicy.administer`), like the rest of Admin.
- **Migrations:** `20261223050812_organisation_settings`, `20261223052833_organisation_drop_slug`, `20261223052837_organisation_doc_prefix`, `20261230091737_organisation_images`.
- **Related:** [role-permissions.md](role-permissions.md), [access-model.md](access-model.md), [clients-module.md](clients-module.md)

---

## 1. Decisions

| # | Decision |
|---|---|
| O1 | The Admin tab is renamed **Manage**. The Organisation card replaces the Owner card, because the Owner always holds every permission. |
| O2 | The organisation name **is** `tenants.name`. Renaming changes it there; it isn't stored a second time. |
| O3 | Any Indian state or union territory can be chosen by its GST code. The default is Kerala (`32`), and the country is India. |
| O4 | There's no public org slug. Instead, a **document prefix** (like `INF`) starts invoice, receipt and payment numbers (`INF-0001`). It only has to be unique within the company. |
| O5 | The logo is a stored file served through short-lived signed links, never a public URL. |
| O6 | Payment gateway keys are secrets, so they never go in the organisation settings. |
| O7 | Fields are added one at a time, as the owner asks for them. |

## 2. Fields

| Field | Rule |
|---|---|
| Organisation name | Required, at most 120 characters. Saved as `tenants.name`. |
| GSTIN | Optional. 15 characters in the GSTN shape, stored in upper case. It must start with the chosen state's code, and its last character must match the mod-36 check (`gstinProblem`). |
| Document prefix | Optional. 2–6 capital letters or digits, with at least one letter. Typed as `INF` or `INF-`; stored without the hyphen. The drawer suggests one from the name: the initials of several words (Explore Wings → `EW`), or the first three letters of a single word (Infynix → `INF`). |
| Logo | PNG, JPEG, WebP or SVG, at most 512 KB. Details in §4. |
| Address | Optional, at most 500 characters. |
| PIN code | Optional. 6 digits, not starting with 0. |
| State | A GST state code from `INDIAN_STATES`. Defaults to `32` (Kerala). |

An empty optional field is saved as null. The friendly error messages come from
`OrganisationService`; the DTO checks only types and lengths.

## 3. Data

**`organisation_settings`** has one row per company, with `tenant_id` as the
primary key. The row is created on the first save. Until then, the API returns
the defaults.

- **Columns:** `gstin`, `doc_prefix`, `address`, `pin_code`, `state_code` (default `'32'`), `logo_key`, `logo_name`, `logo_size`, `logo_content_type`, `updated_by`, `updated_at`.
- **Checks:**
  - `organisation_settings_doc_prefix`: `^[A-Z0-9]{2,6}$`.
  - `organisation_settings_state_code`: two digits.
  - `organisation_settings_logo_shape`: the four logo columns are either all set or all null.
- **Access:** RLS via `tenantIsolation`. The tenant role has SELECT, INSERT and UPDATE, but not DELETE.
- **Name:** renamed through `TenantsRepository.rename` on the owner connection, because `tenants` is outside RLS.

## 4. Logo

- **Upload** (`organisation-files.ts`):
  - Uploads are streamed straight to `FILES_DISK` at `tenants/<tenantId>/organisation/logo-<uuid>.<ext>`.
  - Images are recognised by their bytes.
  - A file is treated as an SVG only if it has a `.svg` name, contains no zero bytes and opens an `<svg>` element.
- **SVG safety** (`svgProblem`):
  - An SVG is read back once stored. It's refused, and its file deleted, if it contains any of these: `<script>`, `<foreignObject>`, `iframe`/`embed`/`object`, `DOCTYPE`/`ENTITY`, `on…=` event handlers, `javascript:`, links to other sites in `href`/`src`/`url()`, or `@import`.
  - The app only shows logos in `<img>`, where scripts never run. Signed links download the file rather than display it.
- **Replace and remove:** the new key is saved first, then the old file is deleted. A failed delete is only logged.
- **Replacing or removing it** deletes the old file, unless a sent quote or proposal printed it ([proposals-module.md](proposals-module.md) §5).
- **Links:** the API returns `logo.url`, a 15-minute signed link, with the name, size and content type.
- **Upload timing:** the logo uploads as soon as it's chosen, separately from Save.

## 4a. Seals and signatures

- **Source of truth:** the company's seals and authorised signatures live here, and nowhere else. Proposals, quotes and invoices pick from these lists; they never take their own uploads.
- **Several of each,** each with a **title** that tells them apart in pickers ("Company seal", "Rahul Menon, Director"). Titles are unique per kind among the ones in use, ignoring case, and at most 80 characters. Up to 10 seals and 10 signatures.
- **Table `organisation_images`:** `kind` (`seal | signature`), `title`, the file's key, name, size and content type, `created_by`, `archived_at`. RLS by `tenant_id`; the app role has no DELETE grant.
- **Files:** the same rules as the logo (PNG, JPEG, WebP or a safe SVG, at most 512 KB), stored at `tenants/<tenantId>/organisation/image-<uuid>.<ext>`. A refused or failed upload deletes its file.
- **Removing archives it** (`archived_at`): it leaves the lists, but the row and the file stay, so a document that already printed it still shows it. Files of archived images are never deleted.
- **Reading from other modules:** the Organisation API is Owner-only. Other modules read the images in their own service, server-side (`organisation_images` where `archived_at is null`, or by id for a document that stored one), and sign their own short-lived links.
- **Saving:** each add, rename and remove saves straight away, separately from the form's Save.

## 5. API

Every route is Owner-only.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/organisation` | The profile (`PublicOrganisation`), with `stateName` and a signed logo link |
| PATCH | `/api/v1/organisation` | Saves the whole profile: `name`, `gstin`, `docPrefix`, `address`, `pinCode`, `stateCode`. A wrong format returns 400 with the reason. |
| POST | `/api/v1/organisation/logo` | Multipart field `file`. Too large returns 413; a wrong type returns 415; a risky SVG returns 400. |
| DELETE | `/api/v1/organisation/logo` | Removes the logo and its file |
| POST | `/api/v1/organisation/images?kind=seal\|signature&title=…` | Multipart field `file`. Adds a seal or signature. 409 for a title in use; 400 at the limit of 10. |
| PATCH | `/api/v1/organisation/images/:id` | `{ title }`: renames one. 409 for a title in use. |
| DELETE | `/api/v1/organisation/images/:id` | Archives one (§4a); the file stays |

Every route returns the whole profile, which includes `seals` and `signatures`, each with a 15-minute signed link.

## 6. Frontend

- **`lib/organisation.ts`:**
  - Types, `organisationQuery`, `updateOrganisation`, `uploadOrganisationLogo` (with progress), `removeOrganisationLogo`.
  - Its own copies of `LOGO_TYPES`, `MAX_LOGO_BYTES` and `INDIAN_STATES`, plus `suggestPrefix` and `samplePrefixNumber`.
- **`admin/components/RolesPanel.tsx`:** the Manage tab, with the Organisation card. The card shows how complete the profile is (`organisationFilled`).
- **`admin/components/OrganisationDrawer.tsx`:**
  - The settings form, with Save in a pinned footer.
  - Under the prefix field, a "Suggest" button and a preview of the first number (`INF-0001`).
  - Logo upload with a preview.
- **`admin/components/OrganisationImagesSection.tsx`:** the Seals and Signatures cards at the end of the drawer. "Add" asks for a title, then the image; each row shows a preview, the title and size, with Rename and Remove (confirmed).
- **`mainpage/components/Sidebar.tsx`:** the Owner's avatar shows the organisation's logo when there is one. Only the Owner can read it, and the avatar falls back to initials if the link fails.

## 7. Code and tests

- **Backend:** `src/organisation/`:
  - `organisation.rules.ts`: states, GSTIN, PIN, prefix and SVG rules.
  - `organisation.repository.ts`, `organisation.service.ts`, `organisation.controller.ts`, `organisation-files.ts`, `dto/organisation.dto.ts`.
- **Tests:** `organisation.rules.spec.ts` covers the GSTIN check character and state prefix, the prefix shape and the SVG refusals. The planned e2e tests are listed in organisation-plan.md §7 and aren't written yet: Owner-only access, a 403 for Manager and Staff, and RLS isolation.

## 8. Still to do

The other fields in [organisation-plan.md](organisation-plan.md) §3:
- display name and business type;
- PAN, CIN and Udyam numbers;
- a fuller address and contact details;
- banking and UPI;
- invoice defaults and series numbering;
- the signatory's name and designation, if a signature's title isn't enough.

Also still to come: a change log for the profile, and actual use of the prefix by the Invoices and Payments modules.
