# Company module

The **Companies** directory: the businesses an agency sells to (B2B). It works
like the [Clients module](clients-module.md), with its own table, imports and
page. Companies are the subjects of **opportunities** in Opportunities
pipelines, which are covered in
[pipeline-module.md Part 7](pipeline-module.md#part-7-opportunities).

- **Status:** built 28 Dec 2026. Backend tested (tsc, vitest, migration dry-runs, live API checks); the screens still need a browser run-through (§8).
- **Backend:** NestJS 12 · Drizzle ORM · PostgreSQL (Neon)
- **Frontend:** React 19 · TanStack Router/Query · Tailwind 4
- **Migrations:**
  - `drizzle/20261228060248_companies_opportunities` (companies, the access items);
  - `drizzle/20261228063524_company_imports` (imports);
  - `drizzle/20261228102855_company_contact` (contact person).
- **Related:** [clients-module.md](clients-module.md), [pipeline-module.md](pipeline-module.md), [access-model.md](access-model.md), [role-permissions.md](role-permissions.md)

---

## 1. The model in one paragraph

A company belongs to one tenant (RLS) and has a **name**, a required **contact
person** with their **contact phone**, and optionally a website, an email and
custom details.

- **Duplicates:** the same business is never stored twice. It's matched on website domain, email or contact phone; a matching name only warns.
- **Clients:** companies are kept apart from Clients. A company's contact person is not a client and never goes into a Clients or Sales pipeline.
- **Pipelines:** a company can be added to **Opportunities pipelines** only, at most once per pipeline.
- **Imports:** a spreadsheet can be imported as a batch, like clients.

Research behind it (Salesforce, HubSpot, Pipedrive, Zoho, Frappe, Twenty) is in
[pipeline-module.md Part 7 §1](pipeline-module.md#part-7-opportunities).

## 2. Data model

### `companies`

| Column | Notes |
|---|---|
| `id`, `tenant_id` | uuid; `tenant_id` cascades with the tenant. Unique `(tenant_id, id)` for tenant-safe foreign keys from deals. |
| `name` | required, not blank (`companies_name_not_blank`) |
| `contact_name` | required, not blank (`companies_contact_name_not_blank`). The person to talk to there. |
| `phone` | optional; shown as **Contact phone** (the contact person's number) |
| `website` | optional |
| `domain` | generated, stored: the website lowercased without protocol, `www.`, port or path (`https://www.Acme.com/about` → `acme.com`) |
| `email` | optional |
| `import_id` | the import that created it; null when added by hand. FK `(tenant_id, import_id)` → `company_imports`, `ON DELETE SET NULL ("import_id")` |
| `custom_details` | jsonb, default `{}` |
| `created_by`, `created_at`, `updated_at` | |

- **Unique per tenant, each only when present:** `domain`, `lower(btrim(email))`, the phone's digits. These are the same expressions as `clients`.
- **Index** on `lower(btrim(name))` for the same-name warning.
- **Access:** RLS via `tenantIsolation`. Granted to `infynix_tenant`.
- **Existing rows:** the contact person migration filled any existing companies with "Not set".

### `company_imports`

Same shape as `client_imports`: one row per spreadsheet, at most 500 rows, a
not-blank `name` and `file_name`, the stored rows, and `created_count`.
Deleting a company lowers its import's `created_count`. Deleting an import with
`withCompanies` removes its companies in chunks first; otherwise they stay, and
their `import_id` is cleared.

## 3. Validation rules

| Field | Rule |
|---|---|
| Name | required, at most 120 characters |
| Contact person | required, at most 120 characters. It can be changed but not cleared. |
| Contact phone | optional, at most 50 characters |
| Website | optional, at most 255 characters, a host with a dot (`WEBSITE_RE`: `acme.com`, `www.acme.com`, `https://acme.com/about`) |
| Email | optional, a valid email, at most 254 characters, stored lowercase |

On edit, an empty string clears website, email or phone.

### Duplicates

- **Form:** a company whose website domain, email or phone digits are already on file is refused with 409, naming it ("A company with this website already exists: Acme."). Checks run in that order.
- **Same name:** a matching name is allowed, because branches and different firms can share one. The form shows "Already on file: …".
- **Race safety:** the unique indexes are the final word. A clash that slips past the check returns a plain 409.
- **Add opportunity form:** a new company that matches one on file reuses it instead (pipeline-module Part 7).

## 4. Contact person

Each company has exactly one contact person, stored on the company (decision
B7, 28 Dec 2026).

- **Required on:**
  - the company form (add and edit);
  - the Add opportunity form, when it creates a new company (picking one already on file needs none);
  - every import row (a row without it is invalid).
- **Shown in:**
  - the Companies table's **Contact** column (name, with the phone under it);
  - mobile cards and the search dialog;
  - the company drawer and the opportunity drawer.
- **Searched** by the Companies list, the search dialog and the Pipeline board search.
- **History:** a change is logged on the company's opportunities as "Contact person: old → new" (`company_edited`).
- **Not built:** several contacts per company with roles and a primary, and a point of contact on an opportunity. See pipeline-todo.md.

## 5. Imports

A spreadsheet (Excel or CSV, first row headings) is imported in chunks of up to
500 rows, like clients. The import screens are the Clients ones, reused through
an `ImportSubject` (`lib/imports.ts`, `COMPANY_IMPORTS`).

- **Columns to map:**
  - required: **Name** and **Contact person**;
  - optional: **Contact phone**, **Website** and **Email**;
  - any other column can be kept as a custom detail.
- **Guessing:** column guessing doesn't take a "Contact name" heading for the company's name.
- **Invalid rows:** no name, no contact person, a website that isn't one, or a bad email.
- **Duplicates:** a website domain, email or phone already on file, or earlier in the same chunk. These aren't created again, but `existingCompanyIds` lets the Pipeline page still add those companies as opportunities.
- **Result:** `created`, `skipped` (invalid plus repeated), `duplicates`.
- **One statement per chunk:** the match, insert and counts are a single CTE (`CompaniesRepository.importRows`).

## 6. API

All routes are under `/api/v1`, with RLS by tenant and `@Can` policies (`CompanyPolicy`).

| Method | Path | Notes |
|---|---|---|
| GET | `/companies?page&pageSize&q&importId` | Paged list, most recently updated first; `q` matches name, contact person, website, email, phone |
| GET | `/companies/similar?name&excludeId` | Same-name warning for the form |
| GET | `/companies/ids?importId=` | Every company id from one import (select by import) |
| GET | `/companies/:id` | |
| POST | `/companies` | `name`, `contactName`, optional `website`, `email`, `phone`, `customDetails`; 409 on a duplicate |
| PATCH | `/companies/:id` | `''` clears website, email or phone |
| DELETE | `/companies/:id`, `/companies` (bulk `ids`) | Opportunities go with it; import counts follow |
| POST | `/companies/import` | One chunk `{ importId, companies[] }` → `created`, `skipped`, `duplicates`, `existingCompanyIds` |
| POST/GET/PATCH/DELETE | `/company-imports` (+ `/search`, `/:id`, `/:id/companies?limit=`) | Same as `/client-imports` |

**Permissions** (access items; defaults for Manager and Staff are the same as `clients.*`):

| Key | Name |
|---|---|
| `companies` | Companies (menu) |
| `companies.add` | Add companies |
| `companies.import` | Import companies |
| `companies.delete` | Delete/edit companies |
| `companies.select` | Select actions |

## 7. Frontend

- **Route:** `/companies` (`page`, `q`, `importId` in the URL). A Sidebar entry, gated by the `companies` menu.
- **Page:** `companies/pages/CompaniesPage.tsx`.
  - **Tabs:** Companies and Imports (remembered in `infynix-companies-tab`), plus an import filter.
  - **Table on desktop:** Name, Contact, Website, Email, Added, Action. **Cards on mobile.**
  - **Toolbar:** a search icon opens `SearchCompaniesDialog`; selection gives bulk delete and Pipeline (Opportunities pipelines only); the **Add company** menu (Form, Import) uses a building-with-plus icon.
- **Form:** `CompanyFields` (Name, Contact person, Contact phone, Website, Email, custom details), used by `AddCompanyDialog`, `CompanyDetailsDrawer` and the Add opportunity form.
- **Shared with Clients:**
  - `clients/components/DirectoryTools.tsx`: tabs, Add menu, import filter;
  - `ClientImportModal`, `ClientImportsPanel`, `ClientImportCard`, `ImportsList`, `ClientSelectionMenu`, all with a `subject` prop.
- **Data:** `lib/companies.ts` (types, queries, `websiteLabel`, `websiteHref`), `lib/imports.ts`.

## 8. Manual run-through

- [ ] Add a company: contact person required; contact phone labelled as the contact's.
- [ ] Edit and delete a company; search by name, contact person, website, email or phone.
- [ ] A second company with the same website, email or phone is refused, naming the first; a same name only warns.
- [ ] Desktop table and mobile cards; the Contact column shows the name and phone.
- [ ] Select → Pipeline offers only Opportunities pipelines.
- [ ] Imports:
  - [ ] Map Name, Contact person, Contact phone, Website and Email (two per line); rows without a contact person are skipped.
  - [ ] View rows filters the list; rename, Move to pipeline and delete work.
  - [ ] A row with a known website counts as already in Companies.
- [ ] Staff without `companies.*` actions don't see Add, Delete or selection.
