import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgPolicy,
  pgRole,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/* ── Tenancy primitives ─────────────────────────────────────────────────── */

/** Roles a person can hold inside one company, highest first. */
export const MEMBER_ROLES = ['owner', 'manager', 'staff'] as const;
export const memberRole = pgEnum('member_role', MEMBER_ROLES);

export const TENANT_STATUSES = ['active', 'suspended'] as const;
export const tenantStatus = pgEnum('tenant_status', TENANT_STATUSES);

/**
 * Menu items are access items; future capabilities (creating a client,
 * exporting an invoice) join the same list as `action` items.
 */
export const ACCESS_KINDS = ['menu', 'action'] as const;
export const accessKind = pgEnum('access_kind', ACCESS_KINDS);

/**
 * The restricted database role every company-scoped query runs as
 * (`SET LOCAL ROLE`, see TenantDb). It can't log in and doesn't bypass
 * row-level security, unlike the connection's owner role.
 */
export const tenantRole = pgRole('infynix_tenant');

/** Rows of a company-owned table are visible only inside that company's transaction. */
const currentTenant = sql`(nullif(current_setting('app.tenant_id', true), ''))::uuid`;
const tenantIsolation = (tenantId: AnyPgColumn) =>
  pgPolicy('tenant_isolation', {
    as: 'permissive',
    for: 'all',
    to: tenantRole,
    using: sql`${tenantId} = ${currentTenant}`,
    withCheck: sql`${tenantId} = ${currentTenant}`,
  });

/* ── Global tables (no tenant) ──────────────────────────────────────────── */

/** A person: one login, in exactly one company, with one role there. */
export const users = pgTable.withRLS(
  'users',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Stored lowercased; the unique index on lower(email) backs that up. */
    email: text().notNull(),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    role: memberRole().notNull().default('staff'),
    /** Infynix staff: can see and suspend any company. */
    isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
    /** Deactivated people can't sign in and lose their sessions. */
    isActive: boolean('is_active').notNull().default(true),
    emailVerified: boolean('email_verified').notNull().default(false),
    lastLoginAt: timestamptz('last_login_at'),
    passwordChangedAt: timestamptz('password_changed_at')
      .notNull()
      .defaultNow(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('users_email_lower_key').on(sql`lower(${t.email})`),
    index('users_tenant_id_idx').on(t.tenantId),
    // Target for same-company foreign keys (e.g. pipeline access rows).
    uniqueIndex('users_tenant_id_id_key').on(t.tenantId, t.id),
    tenantIsolation(t.tenantId),
  ],
);

/** A client company, created by self-serve sign-up. */
export const tenants = pgTable('tenants', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  status: tenantStatus().notNull().default('active'),
  /** Reserved for billing; every company is on `free` for now. */
  plan: text().notNull().default('free'),
  createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Everything a person can be granted: the sidebar menus today, and other
 * capabilities later (`kind = 'action'`). The list is global on purpose:
 * every company sees the same menus, only the grants differ.
 */
export const accessItems = pgTable(
  'access_items',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Stable identifier used by the API and the frontend (`clients`, `crm`, ...). */
    key: text().notNull(),
    label: text().notNull(),
    kind: accessKind().notNull().default('menu'),
    /** For an action, the menu it belongs to (`crm`, `clients`); null for menus. */
    parentKey: text('parent_key'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('access_items_key_key').on(t.key),
    index('access_items_kind_sort_idx').on(t.kind, t.sortOrder),
  ],
);

/**
 * A grant: this person may use this access item. Absence means no access.
 * Owners are implicit (they get everything without rows, see AccessService).
 */
export const userAccess = pgTable.withRLS(
  'user_access',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    accessItemId: uuid('access_item_id')
      .notNull()
      .references(() => accessItems.id, { onDelete: 'cascade' }),
    grantedBy: uuid('granted_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('user_access_user_item_key').on(t.userId, t.accessItemId),
    index('user_access_tenant_idx').on(t.tenantId),
    index('user_access_user_idx').on(t.userId),
    // The person must belong to the same company as the grant.
    foreignKey({
      name: 'user_access_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('cascade'),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * A role's permission: every manager (or staff member) in this company may use
 * this access item. Owners are implicit and never stored. This replaced the
 * per-person `user_access` grants (docs/role-permissions.md).
 */
export const roleAccess = pgTable.withRLS(
  'role_access',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    role: memberRole().notNull(),
    accessItemId: uuid('access_item_id')
      .notNull()
      .references(() => accessItems.id, { onDelete: 'cascade' }),
    grantedBy: uuid('granted_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('role_access_tenant_role_item_key').on(t.tenantId, t.role, t.accessItemId),
    check('role_access_not_owner', sql`${t.role} <> 'owner'`),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * Server-side sessions for @nestjs/authentication. A session belongs to a
 * person; their company is on the users row.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: text().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    lastActiveAt: timestamptz('last_active_at').notNull(),
    mfa: text(),
    metadata: jsonb().$type<Record<string, unknown>>(),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

/* ── Company-owned records ────────────────────────────────────────────────── */

/** One normalized spreadsheet row kept with the import it came from. */
export interface ClientImportRow {
  name: string;
  email: string | null;
  phone: string | null;
  customDetails: Record<string, unknown>;
}

/**
 * A client import started in the UI. The raw rows are appended as the
 * frontend uploads chunks; counts are incremented for accepted/rejected rows.
 */
export const clientImports = pgTable.withRLS(
  'client_imports',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    fileName: text('file_name').notNull(),
    rowCount: integer('row_count').notNull(),
    createdCount: integer('created_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    rows: jsonb('rows').$type<ClientImportRow[]>().notNull().default([]),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('client_imports_tenant_id_idx').on(t.tenantId),
    // Target for same-company foreign keys (clients.import_id).
    uniqueIndex('client_imports_tenant_id_id_key').on(t.tenantId, t.id),
    check('client_imports_row_count_max', sql`${t.rowCount} <= 500`),
    check('client_imports_name_not_blank', sql`length(btrim(${t.name})) > 0`),
    check(
      'client_imports_file_name_not_blank',
      sql`length(btrim(${t.fileName})) > 0`,
    ),
    tenantIsolation(t.tenantId),
  ],
);

/** A customer of the company, with the contact details the frontend collects. */
export const clients = pgTable.withRLS(
  'clients',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    email: text(),
    phone: text(),
    /** The buyer's GSTIN and GST state code: they pre-fill a quote or proposal (docs/proposals-module.md). */
    gstin: text('gstin'),
    stateCode: text('state_code'),
    /** Null for clients created before imports or added one by one. */
    importId: uuid('import_id'),
    customDetails: jsonb('custom_details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('clients_tenant_id_idx').on(t.tenantId),
    index('clients_import_id_idx').on(t.importId),
    // The import must belong to the same company. Deleting an import clears
    // only import_id: the migration writes ON DELETE SET NULL ("import_id")
    // (Postgres 15+), which drizzle can't express; plain SET NULL would also
    // null tenant_id, which can't be null. A null import_id always passes.
    foreignKey({
      name: 'clients_import_fk',
      columns: [t.tenantId, t.importId],
      foreignColumns: [clientImports.tenantId, clientImports.id],
    }).onDelete('set null'),
    // Lets the CRM reference a client through (tenant_id, id), so a deal can
    // never point at another company's client even if RLS is bypassed.
    uniqueIndex('clients_tenant_id_id_key').on(t.tenantId, t.id),
    // No duplicate people within a company (the same person may be a client
    // of two companies). Email matches ignoring case and spaces; phone matches
    // on digits only, so "+91 80035 09196" = "+918003509196". The app checks
    // first and reports duplicates; these make it airtight under concurrency.
    // Queries that look clients up by contact must use these exact expressions.
    uniqueIndex('clients_tenant_email_key')
      .on(t.tenantId, sql`lower(btrim(${t.email}))`)
      .where(sql`${t.email} is not null`),
    uniqueIndex('clients_tenant_phone_key')
      .on(t.tenantId, sql`regexp_replace(${t.phone}, '\\D', '', 'g')`)
      .where(sql`regexp_replace(${t.phone}, '\\D', '', 'g') <> ''`),
    check('clients_state_code', sql`${t.stateCode} ~ '^[0-9]{2}$'`),
    check('clients_name_not_blank', sql`length(btrim(${t.name})) > 0`),
    check(
      'clients_contact_required',
      sql`${t.email} is not null or ${t.phone} is not null`,
    ),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * A business the company sells to (B2B), the subject of opportunities in
 * Companies pipelines (docs/pipeline-module.md Part 7). Built like `clients`.
 */
/** One row of a company import, as received (docs/pipeline-module.md Part 7). */
export interface CompanyImportRow {
  name: string;
  contactName: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  customDetails: Record<string, unknown>;
}

/** A company import started in the UI: the same shape as client_imports. */
export const companyImports = pgTable.withRLS(
  'company_imports',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    fileName: text('file_name').notNull(),
    rowCount: integer('row_count').notNull(),
    createdCount: integer('created_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    rows: jsonb('rows').$type<CompanyImportRow[]>().notNull().default([]),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('company_imports_tenant_id_idx').on(t.tenantId),
    uniqueIndex('company_imports_tenant_id_id_key').on(t.tenantId, t.id),
    check('company_imports_row_count_max', sql`${t.rowCount} <= 500`),
    check('company_imports_name_not_blank', sql`length(btrim(${t.name})) > 0`),
    check('company_imports_file_name_not_blank', sql`length(btrim(${t.fileName})) > 0`),
    tenantIsolation(t.tenantId),
  ],
);

export const companies = pgTable.withRLS(
  'companies',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    website: text(),
    /**
     * The website's host, lowercased, without protocol, www., port or path:
     * "https://www.Acme.com/about" → "acme.com". Duplicates are caught on it.
     */
    domain: text().generatedAlwaysAs(
      sql`lower(nullif(regexp_replace(btrim(website), '^([a-z][a-z0-9+.-]*://)?(www\\.)?([^/?#:]+).*$', '\\3', 'i'), ''))`,
    ),
    email: text(),
    /** The person to talk to at the company; required. `phone` is this person's number. */
    contactName: text('contact_name').notNull(),
    phone: text(),
    /** The buyer's GSTIN and GST state code: they pre-fill a quote or proposal (docs/proposals-module.md). */
    gstin: text('gstin'),
    stateCode: text('state_code'),
    /** Null for companies added one by one. */
    importId: uuid('import_id'),
    customDetails: jsonb('custom_details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('companies_tenant_id_idx').on(t.tenantId),
    index('companies_import_id_idx').on(t.importId),
    // Same-company import; the migration writes ON DELETE SET NULL ("import_id"),
    // as for clients_import_fk.
    foreignKey({
      name: 'companies_import_fk',
      columns: [t.tenantId, t.importId],
      foreignColumns: [companyImports.tenantId, companyImports.id],
    }).onDelete('set null'),
    // Target for tenant-safe foreign keys from deals.
    uniqueIndex('companies_tenant_id_id_key').on(t.tenantId, t.id),
    // No duplicate businesses within a company: same website domain, email or
    // phone (same expressions as clients). A matching name is only a warning
    // in the app, since branches and different firms can share a name.
    uniqueIndex('companies_tenant_domain_key')
      .on(t.tenantId, t.domain)
      .where(sql`${t.domain} is not null`),
    uniqueIndex('companies_tenant_email_key')
      .on(t.tenantId, sql`lower(btrim(${t.email}))`)
      .where(sql`${t.email} is not null`),
    uniqueIndex('companies_tenant_phone_key')
      .on(t.tenantId, sql`regexp_replace(${t.phone}, '\\D', '', 'g')`)
      .where(sql`regexp_replace(${t.phone}, '\\D', '', 'g') <> ''`),
    index('companies_tenant_name_idx').on(t.tenantId, sql`lower(btrim(${t.name}))`),
    check('companies_state_code', sql`${t.stateCode} ~ '^[0-9]{2}$'`),
    check('companies_name_not_blank', sql`length(btrim(${t.name})) > 0`),
    check('companies_contact_name_not_blank', sql`length(btrim(${t.contactName})) > 0`),
    tenantIsolation(t.tenantId),
  ],
);

/* ── CRM ─────────────────────────────────────────────────────────────────── */

/**
 * How a pipeline picks the owner of new deals, and how a deal's current owner
 * was assigned (see docs/pipeline-module.md Part 2). `manual` as a source means
 * a person picked the owner in the deal drawer.
 */
export const CRM_ASSIGNMENT_RULES = [
  'creator',
  'manual',
  'round_robin',
  'single_user',
] as const;
export type CrmAssignmentRule = (typeof CRM_ASSIGNMENT_RULES)[number];
const assignmentValues = sql.raw(
  CRM_ASSIGNMENT_RULES.map((rule) => `'${rule}'`).join(', '),
);

/**
 * Who a pipeline's deals are for (docs/pipeline-module.md Part 7): `client`
 * pipelines hold deals on clients (people), `company` pipelines hold
 * opportunities on companies. Fixed once the pipeline has deals.
 */
export const CRM_PIPELINE_KINDS = ['client', 'company'] as const;
export type CrmPipelineKind = (typeof CRM_PIPELINE_KINDS)[number];

/**
 * Stored deal statuses (docs/crm-statuses.md). The card also
 * shows follow-up states (follow-up, missed, to approve) worked out when read.
 */
export const CRM_DEAL_STATUSES = [
  'new',
  'active',
  'no_answer',
  'on_hold',
  'qualified',
  'won',
  'lost',
  'disqualified',
  'reopened',
] as const;
export type CrmDealStatus = (typeof CRM_DEAL_STATUSES)[number];
/** Closed: won, lost, disqualified. Reopening takes one back to Reopened. */
export const CRM_CLOSED_STATUSES: readonly CrmDealStatus[] = ['won', 'lost', 'disqualified'];
/** What an assignee may be allowed to choose by hand, and `reopen` (pipeline toggles, Q14). */
export const CRM_STATUS_CHOICES = ['active', 'on_hold', 'qualified', 'won', 'lost', 'disqualified', 'reopen'] as const;
export type CrmDealStatusChoice = (typeof CRM_STATUS_CHOICES)[number];

/**
 * A pipeline owns an ordered list of stages and the deals inside it. Every
 * company has at least one; `list()` creates a default "Sales" pipeline the
 * first time the CRM is opened.
 */
export const crmPipelines = pgTable.withRLS(
  'crm_pipelines',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** Who the deals are for: clients (deals) or companies (opportunities). */
    kind: text().$type<CrmPipelineKind>().notNull().default('client'),
    /** Order in the pipeline picker; lower first. */
    position: integer().notNull().default(0),
    /** Who owns deals added from now on. */
    assignmentRule: text('assignment_rule')
      .$type<CrmAssignmentRule>()
      .notNull()
      .default('creator'),
    /** The `single_user` rule's person; must be on this pipeline's access list. */
    singleUserId: uuid('single_user_id'),
    /** Where round robin carries on: shared by the rule and the Share tool. */
    roundRobinCursor: integer('round_robin_cursor').notNull().default(0),
    /**
     * Which statuses (and `reopen`) a deal's assignee may choose by hand
     * (docs/crm-statuses.md §4): `{ "won": false }` turns one
     * off; a missing key is on. The Owner can always choose any.
     */
    statusPermissions: jsonb('status_permissions').$type<Partial<Record<CrmDealStatusChoice, boolean>>>().notNull().default({}),
    /** A deal with no activity for this many days shows as Stale (Q17); null = off. */
    staleDays: smallint('stale_days'),
    /** Who created it (null for the seeded default and pipelines made before this was recorded). */
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  // Annotated: pipelines and their access list reference each other.
  (t): PgTableExtraConfigValue[] => [
    index('crm_pipelines_tenant_id_idx').on(t.tenantId),
    check(
      'crm_pipelines_assignment_rule',
      sql`${t.assignmentRule} in (${assignmentValues})`,
    ),
    check(
      'crm_pipelines_round_robin_cursor_nonnegative',
      sql`${t.roundRobinCursor} >= 0`,
    ),
    check('crm_pipelines_stale_days', sql`${t.staleDays} is null or ${t.staleDays} between 1 and 365`),
    // The single-user target must be on the access list. The migration writes
    // ON DELETE SET NULL ("single_user_id"): only that column, not tenant/pipeline.
    foreignKey({
      name: 'crm_pipelines_single_user_fk',
      columns: [t.tenantId, t.id, t.singleUserId],
      foreignColumns: [
        crmPipelineUsers.tenantId,
        crmPipelineUsers.pipelineId,
        crmPipelineUsers.userId,
      ],
    }).onDelete('set null'),
    index('crm_pipelines_position_idx').on(t.position),
    // Target for tenant-safe foreign keys from stages and deals.
    uniqueIndex('crm_pipelines_tenant_id_id_key').on(t.tenantId, t.id),
    // Lets a deal carry its pipeline's kind, so the two can never disagree.
    uniqueIndex('crm_pipelines_tenant_id_kind_key').on(t.tenantId, t.id, t.kind),
    check(
      'crm_pipelines_kind',
      sql.raw(`kind IN (${CRM_PIPELINE_KINDS.map((k) => `'${k}'`).join(', ')})`),
    ),
    uniqueIndex('crm_pipelines_tenant_name_key').on(
      t.tenantId,
      sql`lower(${t.name})`,
    ),
    check('crm_pipelines_name_not_blank', sql`length(btrim(${t.name})) > 0`),
    check('crm_pipelines_position_nonnegative', sql`${t.position} >= 0`),
    tenantIsolation(t.tenantId),
  ],
);

/** A column on the board; stages are unique per pipeline (case-insensitively). */
export const crmPipelineStages = pgTable.withRLS(
  'crm_pipeline_stages',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id').notNull(),
    name: text().notNull(),
    /** Column order; lower first. */
    position: integer().notNull().default(0),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('crm_pipeline_stages_pipeline_position_idx').on(
      t.pipelineId,
      t.position,
    ),
    uniqueIndex('crm_pipeline_stages_pipeline_name_key').on(
      t.pipelineId,
      sql`lower(${t.name})`,
    ),
    // A deal references its stage through (tenant, pipeline, stage), so a
    // stage from another pipeline or company is impossible.
    uniqueIndex('crm_pipeline_stages_tenant_pipeline_id_key').on(
      t.tenantId,
      t.pipelineId,
      t.id,
    ),
    foreignKey({
      name: 'crm_pipeline_stages_pipeline_fk',
      columns: [t.tenantId, t.pipelineId],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id],
    }).onDelete('cascade'),
    check(
      'crm_pipeline_stages_name_not_blank',
      sql`length(btrim(${t.name})) > 0`,
    ),
    check('crm_pipeline_stages_position_nonnegative', sql`${t.position} >= 0`),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * A client's (or, in a Companies pipeline, a company's) participation in one
 * pipeline — the "CRM id". The client or company owns the contact details; the
 * deal only points at it. One may appear in many pipelines, but only once in
 * any single pipeline. Company deals are called opportunities in the UI.
 */
export const crmDeals = pgTable.withRLS(
  'crm_deals',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id').notNull(),
    /** The pipeline's kind, copied and kept equal by a foreign key. */
    kind: text().$type<CrmPipelineKind>().notNull().default('client'),
    stageId: uuid('stage_id').notNull(),
    /** Set on client deals only (later also a company deal's contact). */
    clientId: uuid('client_id'),
    /** Set on company deals (opportunities) only. */
    companyId: uuid('company_id'),
    /** Order inside the stage; lower first. */
    position: integer().notNull().default(0),
    /** The deal's owner; null = unassigned. Must be on this pipeline's access list. */
    ownerId: uuid('owner_id'),
    /** How the current owner was assigned; meaningful only while `owner_id` is set. */
    assignmentSource: text('assignment_source').$type<CrmAssignmentRule>(),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    /** The latest remarks; each replaced text goes into the deal's history. */
    remarks: text('remarks'),
    /**
     * The deal this one was copied from by Add to another pipeline
     * (docs/pipeline-module.md Part 5 H1); null for others, or once that deal is deleted.
     */
    sourceDealId: uuid('source_deal_id'),
    /**
     * When the deal entered its current pipeline: set on insert, and reset by
     * the `crm_deals_pipeline_joined` trigger when it moves to another one.
     * A payment rule anchored on the deal counts from here (docs/payments-module.md P2).
     */
    pipelineJoinedAt: timestamptz('pipeline_joined_at').notNull().defaultNow(),
    /**
     * The deal's status (docs/crm-statuses.md). Stored:
     * new, active, no_answer, on_hold, qualified, won, lost, disqualified,
     * reopened. While a follow-up is open the card shows the follow-up's state
     * instead (worked out when read). New turns Active by trigger on the first
     * remarks or stage move; follow-up approvals and cancels move it by trigger.
     */
    status: text().$type<CrmDealStatus>().notNull().default('new'),
    /** Why it was lost or disqualified, or reopened (free text). */
    statusReason: text('status_reason'),
    /** The last status chosen by hand, and by whom: a change here is logged. */
    statusChangedAt: timestamptz('status_changed_at'),
    statusChangedBy: uuid('status_changed_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('crm_deals_remarks_length', sql`char_length(${t.remarks}) <= 2000`),
    check('crm_deals_status', sql`${t.status} in (${sql.raw(CRM_DEAL_STATUSES.map((v) => `'${v}'`).join(', '))})`),
    check('crm_deals_status_reason_length', sql`char_length(${t.statusReason}) <= 500`),
    // Target for tenant-safe foreign keys from payments.
    uniqueIndex('crm_deals_tenant_id_id_key').on(t.tenantId, t.id),
    foreignKey({
      name: 'crm_deals_source_deal_fk',
      columns: [t.sourceDealId],
      foreignColumns: [t.id],
    }).onDelete('set null'),
    index('crm_deals_stage_position_idx').on(t.stageId, t.position),
    index('crm_deals_pipeline_idx').on(t.pipelineId),
    index('crm_deals_client_id_idx').on(t.clientId),
    index('crm_deals_company_id_idx').on(t.companyId),
    // Once per pipeline: a client in a Clients pipeline, a company in a
    // Companies pipeline. Keyed on kind so a future contact client_id on a
    // company deal doesn't count.
    uniqueIndex('crm_deals_tenant_pipeline_client_key')
      .on(t.tenantId, t.pipelineId, t.clientId)
      .where(sql`kind = 'client'`),
    uniqueIndex('crm_deals_tenant_pipeline_company_key')
      .on(t.tenantId, t.pipelineId, t.companyId)
      .where(sql`kind = 'company'`),
    // Exactly the subject its kind needs (docs/pipeline-module.md Part 7).
    check(
      'crm_deals_subject',
      sql`(kind = 'client' AND client_id IS NOT NULL AND company_id IS NULL) OR (kind = 'company' AND company_id IS NOT NULL AND client_id IS NULL)`,
    ),
    foreignKey({
      name: 'crm_deals_pipeline_fk',
      columns: [t.tenantId, t.pipelineId],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id],
    }).onDelete('restrict'),
    // The deal's kind is its pipeline's: a move to a pipeline of the other
    // kind fails, and a pipeline's kind can't change while it has deals.
    foreignKey({
      name: 'crm_deals_pipeline_kind_fk',
      columns: [t.tenantId, t.pipelineId, t.kind],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id, crmPipelines.kind],
    }),
    foreignKey({
      name: 'crm_deals_company_fk',
      columns: [t.tenantId, t.companyId],
      foreignColumns: [companies.tenantId, companies.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'crm_deals_pipeline_stage_fk',
      columns: [t.tenantId, t.pipelineId, t.stageId],
      foreignColumns: [
        crmPipelineStages.tenantId,
        crmPipelineStages.pipelineId,
        crmPipelineStages.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'crm_deals_client_fk',
      columns: [t.tenantId, t.clientId],
      foreignColumns: [clients.tenantId, clients.id],
    }).onDelete('cascade'),
    check('crm_deals_position_nonnegative', sql`${t.position} >= 0`),
    check(
      'crm_deals_assignment_source',
      sql`${t.assignmentSource} is null or ${t.assignmentSource} in (${assignmentValues})`,
    ),
    // An owner must be on this pipeline's access list. The migration writes
    // ON DELETE SET NULL ("owner_id"): losing access unassigns, never fails.
    foreignKey({
      name: 'crm_deals_owner_fk',
      columns: [t.tenantId, t.pipelineId, t.ownerId],
      foreignColumns: [
        crmPipelineUsers.tenantId,
        crmPipelineUsers.pipelineId,
        crmPipelineUsers.userId,
      ],
    }).onDelete('set null'),
    index('crm_deals_pipeline_owner_idx').on(t.pipelineId, t.ownerId),
    // "Oldest unassigned first" for Share and Give.
    index('crm_deals_pipeline_unassigned_idx')
      .on(t.pipelineId, t.createdAt, t.id)
      .where(sql`${t.ownerId} is null`),
    tenantIsolation(t.tenantId),
  ],
);

export const CRM_DEAL_LOG_ACTIONS = [
  'created',
  'stage_changed',
  'moved',
  'added_to_pipeline',
  'copied_from',
  'owner_changed',
  'remarks_updated',
  'client_edited',
  // The opportunity's company was edited (docs/pipeline-module.md Part 7).
  'company_edited',
  // Follow-ups on the deal (docs/pipeline-module.md Part 6 F10).
  'followup_scheduled',
  'followup_rescheduled',
  'followup_edited',
  'followup_reassigned',
  'followup_completed',
  'followup_failed',
  'followup_failed_reason',
  'followup_cancelled',
  'followup_reopened',
  'followup_deleted',
  // A follow-up edited onto another deal: the old deal says where it went, the new one where it came from.
  'followup_moved_away',
  'followup_moved_here',
  // The assignee asks to cancel; the creator or Owner approves (followup_cancelled) or declines.
  'followup_cancel_requested',
  'followup_cancel_declined',
  'followup_cancel_withdrawn',
  // The creator or Owner approved a completed follow-up: it ends, with its notes and outcome.
  'followup_approved',
  // Payments on the deal (docs/payments-module.md), written by the payments triggers.
  'payment_recorded',
  'payment_voided',
  // A status chosen by hand (docs/crm-statuses.md), reopen included.
  'status_changed',
  // Quotes and proposals on the deal (docs/proposals-module.md), written by the proposals trigger.
  'proposal_created',
  'proposal_sent',
  'proposal_reopened',
  'proposal_accepted',
  'proposal_declined',
] as const;
export type CrmDealLogAction = (typeof CRM_DEAL_LOG_ACTIONS)[number];

/**
 * A deal's history (docs/pipeline-module.md Part 5). Written only by the
 * `crm_deal_log` triggers on crm_deals and clients, in the same statement as
 * the change; the tenant role may read and insert, never edit. Names are
 * stored as they were (H6). `actor_id` null with `details.automatic` marks a
 * change no person made directly.
 */
export const crmDealLogs = pgTable.withRLS(
  'crm_deal_logs',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    dealId: uuid('deal_id')
      .notNull()
      .references((): AnyPgColumn => crmDeals.id, { onDelete: 'cascade' }),
    action: text().$type<CrmDealLogAction>().notNull(),
    actorId: uuid('actor_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name'),
    details: jsonb().notNull().default({}),
    // clock_timestamp in the trigger: entries of one transaction keep their order.
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('crm_deal_logs_deal_created_idx').on(t.dealId, t.createdAt, t.id),
    check(
      'crm_deal_logs_action',
      sql.raw(`action IN (${CRM_DEAL_LOG_ACTIONS.map((a) => `'${a}'`).join(', ')})`),
    ),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * Pipeline access: who may see and work in a pipeline. Owners never have rows
 * (they see every pipeline); everyone else needs one, on top of the `crm` menu
 * grant. Deal assignment will later draw its candidates from this list.
 */
export const crmPipelineUsers = pgTable.withRLS(
  'crm_pipeline_users',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id').notNull(),
    userId: uuid('user_id').notNull(),
    grantedBy: uuid('granted_by').references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  // Annotated: pipelines and their access list reference each other.
  (t): PgTableExtraConfigValue[] => [
    primaryKey({
      name: 'crm_pipeline_users_pkey',
      columns: [t.pipelineId, t.userId],
    }),
    // Target for tenant-safe foreign keys: a deal's owner and a pipeline's
    // single-user target must be on that pipeline's access list.
    uniqueIndex('crm_pipeline_users_tenant_pipeline_user_key').on(
      t.tenantId,
      t.pipelineId,
      t.userId,
    ),
    index('crm_pipeline_users_user_idx').on(t.userId),
    foreignKey({
      name: 'crm_pipeline_users_pipeline_fk',
      columns: [t.tenantId, t.pipelineId],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id],
    }).onDelete('cascade'),
    // The person must belong to the same company as the pipeline.
    foreignKey({
      name: 'crm_pipeline_users_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('cascade'),
    tenantIsolation(t.tenantId),
  ],
);

export type CrmPipelineRow = typeof crmPipelines.$inferSelect;
export type CrmPipelineStageRow = typeof crmPipelineStages.$inferSelect;
export type CrmDealRow = typeof crmDeals.$inferSelect;

/* ── Reports ─────────────────────────────────────────────────────────────── */

export const reports = pgTable.withRLS(
  'reports',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    reportDate: date('report_date', { mode: 'string' }).notNull(),
    reportItems: jsonb('report_items').$type<string[]>().notNull().default([]),
    createdBy: uuid('created_by'),
    submittedAt: timestamptz('submitted_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    editedAt: timestamptz('edited_at'),
    attachmentType: text('attachment_type'),
    attachmentUrl: text('attachment_url'),
    /** An uploaded file: its key in the storage bucket, original name, size and stored type. */
    attachmentKey: text('attachment_key'),
    attachmentName: text('attachment_name'),
    attachmentSize: integer('attachment_size'),
    attachmentContentType: text('attachment_content_type'),
    remarks: text('remarks'),
  },
  (t) => [
    index('reports_tenant_id_idx').on(t.tenantId),
    index('reports_report_date_idx').on(t.reportDate),
    index('reports_created_by_idx').on(t.createdBy),
    index('reports_submitted_at_idx').on(t.submittedAt),
    // The migration writes ON DELETE SET NULL ("created_by"): deleting a person keeps their reports.
    foreignKey({
      name: 'reports_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    uniqueIndex('reports_tenant_created_by_date_key').on(
      t.tenantId,
      t.createdBy,
      t.reportDate,
    ),
    check('reports_items_array', sql`jsonb_typeof(${t.reportItems}) = 'array'`),
    check(
      'reports_attachment_type_valid',
      sql`${t.attachmentType} IS NULL OR ${t.attachmentType} IN ('url', 'file')`,
    ),
    // Exactly one shape: nothing, a link, or a stored file (never a mix).
    check(
      'reports_attachment_shape',
      sql`(
        (${t.attachmentType} IS NULL AND ${t.attachmentUrl} IS NULL AND ${t.attachmentKey} IS NULL)
        OR (${t.attachmentType} = 'url' AND ${t.attachmentUrl} IS NOT NULL AND ${t.attachmentKey} IS NULL)
        OR (${t.attachmentType} = 'file' AND ${t.attachmentUrl} IS NULL AND ${t.attachmentKey} IS NOT NULL
            AND ${t.attachmentName} IS NOT NULL AND ${t.attachmentSize} IS NOT NULL
            AND ${t.attachmentContentType} IS NOT NULL)
      )`,
    ),
    // One file belongs to one report.
    uniqueIndex('reports_attachment_key_key').on(t.attachmentKey),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * A report's history, for the drawer's Logs tab: submitted, edited (with what
 * changed) and remarks set or cleared, with who and when. Written in the same
 * statement as the change it records. Seen by whoever can see the report.
 */
export const REPORT_LOG_ACTIONS = ['submitted', 'edited', 'remarked', 'remarks_cleared'] as const;
export const reportLogs = pgTable.withRLS(
  'report_logs',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    reportId: uuid('report_id')
      .notNull()
      .references((): AnyPgColumn => reports.id, { onDelete: 'cascade' }),
    action: text('action').$type<(typeof REPORT_LOG_ACTIONS)[number]>().notNull(),
    actorId: uuid('actor_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    /** edited: { changes: ('date' | 'works' | 'attachment')[] }; remarked: { remarks }. */
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('report_logs_report_created_idx').on(t.reportId, t.createdAt),
    check(
      'report_logs_action_valid',
      sql`${t.action} IN ('submitted', 'edited', 'remarked', 'remarks_cleared')`,
    ),
    tenantIsolation(t.tenantId),
  ],
);

export const reportSettings = pgTable.withRLS(
  'report_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    /** IANA zone that "today", the due time and off days are read in. */
    timezone: text().notNull().default('Asia/Kolkata'),
    /** Reports submitted after this time on the day they cover are late; null = no due time. */
    dueTime: time('due_time'),
    skipDays: smallint('skip_days').array().notNull().default([]),
    updatedBy: uuid('updated_by'),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // The migration writes ON DELETE SET NULL ("updated_by").
    foreignKey({
      name: 'report_settings_updated_by_fk',
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    tenantIsolation(t.tenantId),
  ],
);

export type ReportRow = typeof reports.$inferSelect;
export type ReportSettingsRow = typeof reportSettings.$inferSelect;

/* ── Calendar (docs/calendar-plan.md) ────────────────────────────────────── */

export const CALENDAR_EVENT_TYPES = ['announcement', 'meeting', 'task', 'followup'] as const;

/** Follow-up statuses (docs/pipeline-module.md Part 6 F3); `failed` is also derived from the clock (F4). */
export const FOLLOWUP_STATUSES = ['follow_up', 'request_cancelation', 'completed', 'failed', 'cancelled', 'approved'] as const;
export type FollowupStatus = (typeof FOLLOWUP_STATUSES)[number];

/** Stored task statuses (decision T1; `failed` and an ended hold are also derived on read, T8). */
export const TASK_STATUSES = [
  'assigned',
  'progress',
  'on_review',
  'on_hold',
  'request_cancelation',
  'cancelled',
  'failed',
  'completed',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type CalendarEventType = (typeof CALENDAR_EVENT_TYPES)[number];

/**
 * Announcements and meetings. Stored status is only scheduled | cancelled;
 * upcoming / live / ended are derived from the time window when read.
 * Deleting is soft (deleted_at), so the activity log keeps its event.
 */
export const calendarEvents = pgTable.withRLS(
  'calendar_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    type: text().notNull().$type<CalendarEventType>(),
    title: text().notNull(),
    description: text(),
    /** Announcements and meetings: scheduled | cancelled. Tasks: a TaskStatus. Follow-ups: a FollowupStatus. */
    status: text()
      .notNull()
      .default('scheduled')
      .$type<'scheduled' | 'cancelled' | TaskStatus | FollowupStatus>(),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at').notNull(),
    /** Meeting only: a room, an address or a link. */
    location: text(),
    /** Meeting only: open (everyone) or private (creator and members). */
    visibility: text().$type<'open' | 'private'>(),
    cancelReason: text('cancel_reason'),
    /** Task only: who does it (ends_at is its deadline). Null once that person is deleted (T6). */
    assigneeId: uuid('assignee_id'),
    priority: text().$type<TaskPriority>(),
    /** Task workflow (T1): where a hold or a cancel request returns to. */
    previousStatus: text('previous_status').$type<TaskStatus>(),
    holdReason: text('hold_reason'),
    holdUntil: timestamptz('hold_until'),
    completionRemarks: text('completion_remarks'),
    /** Times the creator sent the work back: drives "Assigned (n)". */
    rejectCount: integer('reject_count').notNull().default(0),
    /** A pending request for more time (one at a time). */
    extensionUntil: timestamptz('extension_until'),
    extensionReason: text('extension_reason'),
    /** Follow-up only: the deal it's about (F2). Deleting the deal deletes its follow-ups (F14). */
    dealId: uuid('deal_id').references((): AnyPgColumn => crmDeals.id, { onDelete: 'cascade' }),
    /** Follow-up only: why it failed (by hand, or the assignee's reason afterwards, F13). */
    failedReason: text('failed_reason'),
    /** Follow-up only: why the Owner reopened it (optional). */
    reopenReason: text('reopen_reason'),
    /** Follow-up only: `no_answer` when the assignee reported no answer (Q12); null when done normally. */
    outcome: text().$type<'no_answer'>(),
    /** Optimistic concurrency: an edit names the version it read. */
    version: integer().notNull().default(1),
    createdBy: uuid('created_by'),
    deletedAt: timestamptz('deleted_at'),
    deletedBy: uuid('deleted_by'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('calendar_events_tenant_starts_idx').on(t.tenantId, t.startsAt),
    index('calendar_events_tenant_ends_idx').on(t.tenantId, t.endsAt),
    index('calendar_events_created_by_idx').on(t.createdBy),
    index('calendar_events_assignee_idx').on(t.tenantId, t.assigneeId),
    // Target for same-company foreign keys from members and the log.
    uniqueIndex('calendar_events_tenant_id_id_key').on(t.tenantId, t.id),
    // The migration writes ON DELETE SET NULL ("created_by") / ("deleted_by"): a deleted person's events stay.
    foreignKey({
      name: 'calendar_events_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'calendar_events_deleted_by_fk',
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    // ON DELETE SET NULL ("assignee_id"); a trigger first hands open tasks back to their creator (T6).
    foreignKey({
      name: 'calendar_events_assignee_fk',
      columns: [t.tenantId, t.assigneeId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    index('calendar_events_deal_idx').on(t.dealId),
    // One active follow-up per deal: open, or completed and waiting for approval.
    uniqueIndex('calendar_events_one_active_followup')
      .on(t.dealId)
      .where(
        sql`${t.type} = 'followup' AND ${t.deletedAt} IS NULL AND ${t.status} IN ('follow_up', 'failed', 'request_cancelation', 'completed')`,
      ),
    check(
      'calendar_events_type_valid',
      sql`${t.type} IN ('announcement', 'meeting', 'task', 'followup')`,
    ),
    check(
      'calendar_events_status_valid',
      sql`(
        (${t.type} IN ('announcement', 'meeting') AND ${t.status} IN ('scheduled', 'cancelled'))
        OR (${t.type} = 'task' AND ${t.status} IN (
          'assigned', 'progress', 'on_review', 'on_hold', 'request_cancelation', 'cancelled', 'failed', 'completed'
        ))
        OR (${t.type} = 'followup' AND ${t.status} IN ('follow_up', 'request_cancelation', 'completed', 'failed', 'cancelled', 'approved'))
      )`,
    ),
    check(
      'calendar_events_title_not_blank',
      sql`length(btrim(${t.title})) > 0`,
    ),
    check('calendar_events_time_order', sql`${t.endsAt} > ${t.startsAt}`),
    // Each type carries exactly its own fields.
    check(
      'calendar_events_type_shape',
      sql`(
        (${t.type} = 'announcement' AND ${t.description} IS NOT NULL
          AND ${t.location} IS NULL AND ${t.visibility} IS NULL AND ${t.priority} IS NULL)
        OR (${t.type} = 'meeting' AND ${t.location} IS NOT NULL
          AND ${t.visibility} IN ('open', 'private') AND ${t.priority} IS NULL)
        OR (${t.type} = 'task' AND ${t.location} IS NULL AND ${t.visibility} IS NULL
          AND ${t.priority} IN ('low', 'medium', 'high', 'urgent'))
        OR (${t.type} = 'followup' AND ${t.location} IS NULL AND ${t.visibility} IS NULL
          AND ${t.priority} IS NULL)
      )`,
    ),
    // A hold always has an end; workflow fields belong to tasks only.
    check(
      'calendar_events_hold_shape',
      sql`(${t.status} <> 'on_hold' OR ${t.holdUntil} IS NOT NULL)`,
    ),
    check('calendar_events_reject_count', sql`${t.rejectCount} >= 0`),
    // Exactly follow-ups carry a deal (F2); only they have a failed reason.
    check(
      'calendar_events_followup_deal',
      sql`(${t.type} = 'followup') = (${t.dealId} IS NOT NULL)`,
    ),
    check('calendar_events_failed_reason', sql`${t.type} = 'followup' OR ${t.failedReason} IS NULL`),
    check('calendar_events_reopen_reason', sql`${t.type} = 'followup' OR ${t.reopenReason} IS NULL`),
    check('calendar_events_outcome', sql`${t.outcome} IS NULL OR (${t.type} = 'followup' AND ${t.outcome} = 'no_answer')`),
    tenantIsolation(t.tenantId),
  ],
);

/** Who is invited to a meeting. The creator is implicitly a member. */
export const calendarMeetingMembers = pgTable.withRLS(
  'calendar_meeting_members',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').notNull(),
    userId: uuid('user_id').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'calendar_meeting_members_pkey',
      columns: [t.tenantId, t.eventId, t.userId],
    }),
    index('calendar_meeting_members_user_idx').on(t.tenantId, t.userId),
    foreignKey({
      name: 'calendar_meeting_members_event_fk',
      columns: [t.tenantId, t.eventId],
      foreignColumns: [calendarEvents.tenantId, calendarEvents.id],
    }).onDelete('cascade'),
    // Deleting a person removes their invitations.
    foreignKey({
      name: 'calendar_meeting_members_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('cascade'),
    tenantIsolation(t.tenantId),
  ],
);

/** Every change to an event: who, what, and the status move, for history later. */
export const calendarEventLog = pgTable.withRLS(
  'calendar_event_log',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').notNull(),
    actorId: uuid('actor_id'),
    action: text().notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    reason: text(),
    meta: jsonb(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('calendar_event_log_event_idx').on(
      t.tenantId,
      t.eventId,
      t.createdAt,
    ),
    foreignKey({
      name: 'calendar_event_log_event_fk',
      columns: [t.tenantId, t.eventId],
      foreignColumns: [calendarEvents.tenantId, calendarEvents.id],
    }).onDelete('cascade'),
    // The migration writes ON DELETE SET NULL ("actor_id").
    foreignKey({
      name: 'calendar_event_log_actor_fk',
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    tenantIsolation(t.tenantId),
  ],
);

export type CalendarEventRow = typeof calendarEvents.$inferSelect;

/**
 * A company's organisation profile (Admin › Manage › Organisation): one row
 * per company. The organisation name is `tenants.name`, not a copy here.
 * The document prefix (like INF) starts the company's invoice, receipt and
 * payment numbers (INF-0001); stored upper-case without the hyphen. The logo is a key on the files disk, served
 * through signed links only.
 */
export const organisationSettings = pgTable.withRLS(
  'organisation_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    gstin: text('gstin'),
    docPrefix: text('doc_prefix'),
    address: text('address'),
    pinCode: text('pin_code'),
    /** GST state code, two digits: 32 is Kerala. */
    stateCode: text('state_code').notNull().default('32'),
    logoKey: text('logo_key'),
    logoName: text('logo_name'),
    logoSize: integer('logo_size'),
    logoContentType: text('logo_content_type'),
    updatedBy: uuid('updated_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('organisation_settings_doc_prefix', sql`${t.docPrefix} ~ '^[A-Z0-9]{2,6}$'`),
    check('organisation_settings_state_code', sql`${t.stateCode} ~ '^[0-9]{2}$'`),
    check(
      'organisation_settings_logo_shape',
      sql`(${t.logoKey} IS NULL) = (${t.logoName} IS NULL)
          AND (${t.logoKey} IS NULL) = (${t.logoSize} IS NULL)
          AND (${t.logoKey} IS NULL) = (${t.logoContentType} IS NULL)`,
    ),
    tenantIsolation(t.tenantId),
  ],
);

/** What an organisation image is: a company seal, or an authorised signature. */
export const ORGANISATION_IMAGE_KINDS = ['seal', 'signature'] as const;
export type OrganisationImageKind = (typeof ORGANISATION_IMAGE_KINDS)[number];

/**
 * The company's seals and signatures (Admin › Manage › Organisation,
 * docs/organisation-module.md §4a): the one place other modules (proposals,
 * quotes, invoices) take them from. Several of each, each with a title.
 * Removing one archives it (`archived_at`): a document that already printed
 * it keeps its file, so files are never deleted while archived.
 */
export const organisationImages = pgTable.withRLS(
  'organisation_images',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    kind: text().$type<OrganisationImageKind>().notNull(),
    title: text().notNull(),
    fileKey: text('file_key').notNull(),
    fileName: text('file_name').notNull(),
    fileSize: integer('file_size').notNull(),
    contentType: text('content_type').notNull(),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
    archivedAt: timestamptz('archived_at'),
  },
  (t) => [
    uniqueIndex('organisation_images_tenant_id_id_key').on(t.tenantId, t.id),
    // Titles tell them apart in pickers: unique per kind among the ones in use.
    uniqueIndex('organisation_images_title_key')
      .on(t.tenantId, t.kind, sql`lower(${t.title})`)
      .where(sql`${t.archivedAt} IS NULL`),
    index('organisation_images_tenant_kind_idx').on(t.tenantId, t.kind, t.createdAt),
    check('organisation_images_kind', sql`${t.kind} IN ('seal', 'signature')`),
    check('organisation_images_title_length', sql`char_length(${t.title}) BETWEEN 1 AND 80`),
    check('organisation_images_file_size', sql`${t.fileSize} > 0`),
    tenantIsolation(t.tenantId),
  ],
);

/* ── Media (docs/cover-studio-and-media-plan.md §4) ─────────────────────────── */

export const MEDIA_FOLDERS = ['proposals', 'quotes', 'organisation'] as const;
export type MediaFolder = (typeof MEDIA_FOLDERS)[number];

/** What a file is. Seals and signatures are listed here, but are only ever used through Organisation. */
export const MEDIA_KINDS = ['image', 'logo', 'seal', 'signature'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/**
 * Every image the company has uploaded, whichever module it came from. `folder`
 * is a label, not part of the file's key, so files can move between folders
 * without breaking what uses them. Triggers keep the Organisation folder in
 * step with the logo, seals and signatures. Removing a file archives it: the
 * documents that use it still show it.
 */
export const mediaFiles = pgTable.withRLS(
  'media_files',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    folder: text().$type<MediaFolder>().notNull(),
    kind: text().$type<MediaKind>().notNull().default('image'),
    name: text().notNull(),
    fileKey: text('file_key').notNull(),
    /** A small copy for lists; null shows the file itself. */
    thumbKey: text('thumb_key'),
    /** Null for files uploaded before this table existed. */
    size: integer(),
    contentType: text('content_type').notNull(),
    width: integer(),
    height: integer(),
    uploadedBy: uuid('uploaded_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    archivedAt: timestamptz('archived_at'),
  },
  (t) => [
    uniqueIndex('media_files_tenant_key_key').on(t.tenantId, t.fileKey),
    index('media_files_tenant_created_idx').on(t.tenantId, t.createdAt, t.id),
    check('media_files_folder', sql.raw(`folder IN (${MEDIA_FOLDERS.map((f) => `'${f}'`).join(', ')})`)),
    check('media_files_kind', sql.raw(`kind IN (${MEDIA_KINDS.map((k) => `'${k}'`).join(', ')})`)),
    tenantIsolation(t.tenantId),
  ],
);

/* ── Payments (docs/payments-module.md) ─────────────────────────────────────── */

export const PAYMENT_METHODS = ['upi', 'bank_transfer', 'cash', 'card', 'net_banking'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** A rule may also accept any method. */
export type PaymentRuleMethod = PaymentMethod | 'any';
export type PaymentRuleAnchor = 'pipeline' | 'deal_joined';

const methodList = PAYMENT_METHODS.map((m) => `'${m}'`).join(', ');

/**
 * A pipeline's payment rule: one-time (1 cycle) or recurring (2-60 cycles every
 * 1-365 days). One active rule per pipeline; once a payment uses it, its terms
 * are fixed and a change archives it and starts a new one (P1, P7).
 */
export const paymentRules = pgTable.withRLS(
  'payment_rules',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id').notNull(),
    title: text().notNull(),
    amount: numeric({ precision: 12, scale: 2, mode: 'string' }).notNull(),
    method: text().$type<PaymentRuleMethod>().notNull().default('any'),
    cycleCount: smallint('cycle_count').notNull().default(1),
    /** Days between cycles; kept (unused) on one-time rules. */
    cycleDays: smallint('cycle_days').notNull().default(30),
    /** Due dates from the rule's start for every deal, or from each deal's joining date (P2). */
    anchor: text().$type<PaymentRuleAnchor>().notNull().default('pipeline'),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    status: text().$type<'active' | 'archived'>().notNull().default('active'),
    remarks: text(),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    archivedAt: timestamptz('archived_at'),
    archivedBy: uuid('archived_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('payment_rules_tenant_id_id_key').on(t.tenantId, t.id),
    // One active rule per pipeline.
    uniqueIndex('payment_rules_active_pipeline_key')
      .on(t.tenantId, t.pipelineId)
      .where(sql`${t.status} = 'active'`),
    index('payment_rules_pipeline_idx').on(t.pipelineId),
    foreignKey({
      name: 'payment_rules_pipeline_fk',
      columns: [t.tenantId, t.pipelineId],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id],
    }).onDelete('cascade'),
    check('payment_rules_title', sql`length(btrim(${t.title})) between 1 and 120`),
    check('payment_rules_amount', sql`${t.amount} > 0`),
    check('payment_rules_method', sql.raw(`method IN ('any', ${methodList})`)),
    check('payment_rules_cycle_count', sql`${t.cycleCount} between 1 and 60`),
    check('payment_rules_cycle_days', sql`${t.cycleDays} between 1 and 365`),
    check('payment_rules_anchor', sql`${t.anchor} in ('pipeline', 'deal_joined')`),
    check('payment_rules_status', sql`${t.status} in ('active', 'archived')`),
    check('payment_rules_remarks', sql`char_length(${t.remarks}) <= 1000`),
    check(
      'payment_rules_archived',
      sql`(${t.status} = 'archived') = (${t.archivedAt} is not null)`,
    ),
    tenantIsolation(t.tenantId),
  ],
);

/**
 * The payments ledger: what was received, never edited or deleted, only voided
 * with a reason (P7). A rule payment fills one cycle of its rule; a free-form
 * payment has no rule. The deal's subject and pipeline are copied so the
 * record outlives a deleted deal.
 */
export const payments = pgTable.withRLS(
  'payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    dealId: uuid('deal_id'),
    clientId: uuid('client_id'),
    companyId: uuid('company_id'),
    pipelineId: uuid('pipeline_id'),
    /** The subject's name when recorded, shown if the client or company goes. */
    subjectName: text('subject_name').notNull(),
    ruleId: uuid('rule_id'),
    cycleNo: smallint('cycle_no'),
    title: text().notNull(),
    amount: numeric({ precision: 12, scale: 2, mode: 'string' }).notNull(),
    method: text().$type<PaymentMethod>().notNull(),
    /** Invoice or transaction reference; optional for now (P5). */
    reference: text(),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    remarks: text(),
    recordedBy: uuid('recorded_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    voidedAt: timestamptz('voided_at'),
    voidedBy: uuid('voided_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    voidReason: text('void_reason'),
  },
  (t) => [
    index('payments_deal_idx').on(t.tenantId, t.dealId),
    index('payments_pipeline_paid_idx').on(t.tenantId, t.pipelineId, t.paidOn),
    index('payments_paid_on_idx').on(t.tenantId, t.paidOn, t.createdAt),
    index('payments_recorded_by_idx').on(t.tenantId, t.recordedBy),
    index('payments_rule_idx').on(t.ruleId),
    // A cycle is paid once (a voided payment frees it).
    uniqueIndex('payments_rule_deal_cycle_key')
      .on(t.ruleId, t.dealId, t.cycleNo)
      .where(sql`${t.voidedAt} is null and ${t.ruleId} is not null`),
    // The migration writes ON DELETE SET NULL ("deal_id"), ("pipeline_id"),
    // ("client_id"), ("company_id"), ("rule_id"): the ledger outlives them.
    foreignKey({
      name: 'payments_deal_fk',
      columns: [t.tenantId, t.dealId],
      foreignColumns: [crmDeals.tenantId, crmDeals.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'payments_pipeline_fk',
      columns: [t.tenantId, t.pipelineId],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'payments_client_fk',
      columns: [t.tenantId, t.clientId],
      foreignColumns: [clients.tenantId, clients.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'payments_company_fk',
      columns: [t.tenantId, t.companyId],
      foreignColumns: [companies.tenantId, companies.id],
    }).onDelete('set null'),
    // ON DELETE SET NULL ("rule_id") in the migration: a deleted pipeline takes
    // its rules; the payments keep their copied title, amount and cycle.
    foreignKey({
      name: 'payments_rule_fk',
      columns: [t.tenantId, t.ruleId],
      foreignColumns: [paymentRules.tenantId, paymentRules.id],
    }).onDelete('set null'),
    check('payments_title', sql`length(btrim(${t.title})) between 1 and 120`),
    check('payments_amount', sql`${t.amount} > 0`),
    check('payments_method', sql.raw(`method IN (${methodList})`)),
    // A rule payment has a cycle; a free-form one has neither (a cycle may
    // outlive its rule's deletion).
    check('payments_rule_cycle', sql`${t.ruleId} is null or ${t.cycleNo} is not null`),
    check('payments_cycle_no', sql`${t.cycleNo} between 1 and 60`),
    check('payments_reference', sql`char_length(${t.reference}) <= 100`),
    check('payments_remarks', sql`char_length(${t.remarks}) <= 1000`),
    check(
      'payments_void',
      sql`(${t.voidedAt} is null) = (${t.voidReason} is null) and char_length(${t.voidReason}) <= 500`,
    ),
    tenantIsolation(t.tenantId),
  ],
);


export const PAYMENT_RULE_LOG_ACTIONS = ['created', 'edited', 'replaced', 'removed'] as const;
export type PaymentRuleLogAction = (typeof PAYMENT_RULE_LOG_ACTIONS)[number];

/**
 * A pipeline's payment-rule history (Payment actions › History): a rule
 * created, edited in place, replaced by a new one (its terms changed after
 * payments were recorded), or removed. Written by the service in the save's
 * transaction. `details` holds the terms, and for edits and replacements the
 * changed fields as `{ field: { from, to } }`. Only appended to: no UPDATE or
 * DELETE for the tenant role.
 */
export const paymentRuleLogs = pgTable.withRLS(
  'payment_rule_logs',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id').notNull(),
    /** The rule the entry is about (the new one for a replacement); kept as a plain id. */
    ruleId: uuid('rule_id'),
    action: text().$type<PaymentRuleLogAction>().notNull(),
    actorId: uuid('actor_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name'),
    details: jsonb().notNull().default({}),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('payment_rule_logs_pipeline_created_idx').on(t.pipelineId, t.createdAt, t.id),
    // Tenant-scoped, as payment_rules: a log can't point at another company's pipeline.
    foreignKey({
      name: 'payment_rule_logs_pipeline_fk',
      columns: [t.tenantId, t.pipelineId],
      foreignColumns: [crmPipelines.tenantId, crmPipelines.id],
    }).onDelete('cascade'),
    check(
      'payment_rule_logs_action',
      sql.raw(`action IN (${PAYMENT_RULE_LOG_ACTIONS.map((a) => `'${a}'`).join(', ')})`),
    ),
    tenantIsolation(t.tenantId),
  ],
);

/* ── Notifications (docs/notification-plan.md) ───────────────────────────── */

/**
 * What a notification is about. Each is also a switch the Owner can turn off
 * for the company (§5a). The `soon` and `missing` reminders arrive in Phase 3.
 */
export const NOTIFICATION_KINDS = [
  'announcements.posted',
  'announcements.changed',
  'announcements.soon',
  'meetings.invited',
  'meetings.changed',
  'meetings.soon',
  'tasks.assigned',
  'tasks.status',
  'tasks.failed',
  'tasks.soon',
  'followups.assigned',
  'followups.status',
  'followups.failed',
  'followups.soon',
  'reports.remarked',
  'reports.missing',
  'payments.recorded',
  'payments.voided',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const kindList = NOTIFICATION_KINDS.map((kind) => `'${kind}'`).join(', ');

/**
 * One person's in-app inbox. RLS keeps rows inside the company, not to the
 * person: every inbox query also filters `user_id`. Dismissing sets
 * `dismissed_at` (the row stays, so a "failed" notice isn't added again).
 */
export const notifications = pgTable.withRLS(
  'notifications',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    kind: text().$type<NotificationKind>().notNull(),
    title: text().notNull(),
    body: text(),
    /** A path in the app; null when there's nothing to open. */
    link: text(),
    /** Who did it; null for the clock, and once that person is deleted. */
    actorId: uuid('actor_id'),
    entityType: text('entity_type'),
    entityId: uuid('entity_id'),
    /** One notification per person per key, so a retry can't notify twice. */
    dedupeKey: text('dedupe_key').notNull(),
    /** How many changes this row stands for (a bulk move folds into one). */
    itemCount: integer('item_count').notNull().default(1),
    readAt: timestamptz('read_at'),
    dismissedAt: timestamptz('dismissed_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notifications_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('notifications_dedupe_key').on(t.tenantId, t.userId, t.dedupeKey),
    index('notifications_user_created_idx').on(t.tenantId, t.userId, t.createdAt.desc()),
    foreignKey({
      name: 'notifications_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('cascade'),
    // The migration writes ON DELETE SET NULL ("actor_id").
    foreignKey({
      name: 'notifications_actor_fk',
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    check('notifications_kind', sql.raw(`kind IN (${kindList})`)),
    check('notifications_title', sql`char_length(${t.title}) between 1 and 200`),
    check('notifications_body', sql`char_length(${t.body}) <= 500`),
    check('notifications_link', sql`${t.link} like '/%' and ${t.link} not like '//%'`),
    check('notifications_item_count', sql`${t.itemCount} >= 1`),
    tenantIsolation(t.tenantId),
  ],
);

/** The Owner's on/off choice per event, for the whole company. No row means on. */
export const notificationSwitches = pgTable.withRLS(
  'notification_switches',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    key: text().$type<NotificationKind>().notNull(),
    enabled: boolean().notNull(),
    updatedBy: uuid('updated_by'),
    /** When it was last switched: failures from before it came back on aren't notified. */
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'notification_switches_pkey', columns: [t.tenantId, t.key] }),
    // The migration writes ON DELETE SET NULL ("updated_by").
    foreignKey({
      name: 'notification_switches_updated_by_fk',
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('set null'),
    check('notification_switches_key', sql.raw(`key IN (${kindList})`)),
    tenantIsolation(t.tenantId),
  ],
);

/* ── Proposals & quotes (docs/proposals-module.md) ──────────────────────────── */

export const PROPOSAL_KINDS = ['quote', 'proposal'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** Stored statuses. A sent document past its valid-until date reads as `expired`, worked out when read. */
export const PROPOSAL_STATUSES = ['draft', 'sent', 'accepted', 'declined'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/**
 * A quote (a form) or a proposal (pages of blocks). The items, pages and
 * design are one JSON document each, checked with Zod on every save
 * (proposals/document.schema.ts), so a save is one atomic write. Editable only
 * as a draft; sending copies everything into `proposal_versions`.
 */
export const proposals = pgTable.withRLS(
  'proposals',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    kind: text().$type<ProposalKind>().notNull(),
    /** INF-2026-0007: the organisation's prefix, the financial year's start, a counter. */
    code: text().notNull(),
    title: text().notNull(),
    status: text().$type<ProposalStatus>().notNull().default('draft'),
    clientId: uuid('client_id'),
    companyId: uuid('company_id'),
    dealId: uuid('deal_id'),
    /** Who it's assigned to. Managers and Staff see what they created or are assigned. */
    ownerId: uuid('owner_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    /** The document's own copy of the customer: name, contact, email, phone, address, gstin, stateCode. */
    buyer: jsonb().$type<Record<string, unknown>>().notNull(),
    items: jsonb().$type<unknown[]>().notNull().default([]),
    pages: jsonb().$type<unknown[]>().notNull().default([]),
    design: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    notes: text(),
    terms: text(),
    validUntil: date('valid_until', { mode: 'string' }),
    sealId: uuid('seal_id'),
    signatureId: uuid('signature_id'),
    /** Worked out from the items on every save, tax included. Recurring items count one period. */
    valueOneOff: numeric('value_one_off', { precision: 12, scale: 2, mode: 'string' }).notNull().default('0'),
    valueRecurring: numeric('value_recurring', { precision: 12, scale: 2, mode: 'string' }).notNull().default('0'),
    valueTotal: numeric('value_total', { precision: 12, scale: 2, mode: 'string' }).notNull().default('0'),
    /** Goes up on every change: a save made from an older copy is refused. */
    revision: integer().notNull().default(1),
    /** The last version sent; 0 = never sent. */
    versionNo: integer('version_no').notNull().default(0),
    sentAt: timestamptz('sent_at'),
    decidedAt: timestamptz('decided_at'),
    archivedAt: timestamptz('archived_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('proposals_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('proposals_tenant_code_key').on(t.tenantId, t.code),
    index('proposals_tenant_created_idx').on(t.tenantId, t.createdAt, t.id),
    index('proposals_deal_idx').on(t.tenantId, t.dealId),
    index('proposals_client_idx').on(t.tenantId, t.clientId),
    index('proposals_company_idx').on(t.tenantId, t.companyId),
    // The migration writes ON DELETE SET NULL ("deal_id"), ("client_id"),
    // ("company_id"): the document keeps its own copy of the customer.
    foreignKey({
      name: 'proposals_deal_fk',
      columns: [t.tenantId, t.dealId],
      foreignColumns: [crmDeals.tenantId, crmDeals.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'proposals_client_fk',
      columns: [t.tenantId, t.clientId],
      foreignColumns: [clients.tenantId, clients.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'proposals_company_fk',
      columns: [t.tenantId, t.companyId],
      foreignColumns: [companies.tenantId, companies.id],
    }).onDelete('set null'),
    foreignKey({
      name: 'proposals_seal_fk',
      columns: [t.tenantId, t.sealId],
      foreignColumns: [organisationImages.tenantId, organisationImages.id],
    }),
    foreignKey({
      name: 'proposals_signature_fk',
      columns: [t.tenantId, t.signatureId],
      foreignColumns: [organisationImages.tenantId, organisationImages.id],
    }),
    check('proposals_kind', sql`${t.kind} in ('quote', 'proposal')`),
    check('proposals_status', sql`${t.status} in ('draft', 'sent', 'accepted', 'declined')`),
    check('proposals_title', sql`length(btrim(${t.title})) between 1 and 160`),
    check('proposals_customer', sql`num_nonnulls(${t.clientId}, ${t.companyId}) <= 1`),
    check('proposals_buyer', sql`length(btrim(coalesce(${t.buyer} ->> 'name', ''))) > 0`),
    tenantIsolation(t.tenantId),
  ],
);

/** What was sent, exactly as it was sent: never changed (the tenant role can't). */
export const proposalVersions = pgTable.withRLS(
  'proposal_versions',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    proposalId: uuid('proposal_id').notNull(),
    versionNo: integer('version_no').notNull(),
    snapshot: jsonb().$type<Record<string, unknown>>().notNull(),
    createdBy: uuid('created_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('proposal_versions_number_key').on(t.tenantId, t.proposalId, t.versionNo),
    foreignKey({
      name: 'proposal_versions_proposal_fk',
      columns: [t.tenantId, t.proposalId],
      foreignColumns: [proposals.tenantId, proposals.id],
    }).onDelete('cascade'),
    tenantIsolation(t.tenantId),
  ],
);

export const PROPOSAL_LOG_ACTIONS = [
  'created',
  'duplicated',
  'edited',
  'sent',
  'reopened',
  'accepted',
  'declined',
  'assigned',
  'archived',
  'restored',
] as const;
export type ProposalLogAction = (typeof PROPOSAL_LOG_ACTIONS)[number];

/** A document's history: who did what, and when. Autosaves by one person within an hour share one `edited` entry. */
export const proposalLogs = pgTable.withRLS(
  'proposal_logs',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    proposalId: uuid('proposal_id').notNull(),
    action: text().$type<ProposalLogAction>().notNull(),
    actorId: uuid('actor_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name'),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('proposal_logs_proposal_idx').on(t.proposalId, t.createdAt, t.id),
    foreignKey({
      name: 'proposal_logs_proposal_fk',
      columns: [t.tenantId, t.proposalId],
      foreignColumns: [proposals.tenantId, proposals.id],
    }).onDelete('cascade'),
    check('proposal_logs_action', sql.raw(`action IN (${PROPOSAL_LOG_ACTIONS.map((a) => `'${a}'`).join(', ')})`)),
    tenantIsolation(t.tenantId),
  ],
);

/** The last number given out per financial year (`year` = the April it starts in). */
export const proposalNumbers = pgTable.withRLS(
  'proposal_numbers',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references((): AnyPgColumn => tenants.id, { onDelete: 'cascade' }),
    year: integer().notNull(),
    value: integer().notNull(),
  },
  (t) => [
    primaryKey({ name: 'proposal_numbers_pkey', columns: [t.tenantId, t.year] }),
    tenantIsolation(t.tenantId),
  ],
);
