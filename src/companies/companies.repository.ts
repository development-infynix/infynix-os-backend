import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { TenantTx } from '../db/tenant-db.js';
import { companies, companyImports } from '../db/schema.js';

/** A business the company sells to (docs/pipeline-module.md Part 7). */
export interface Company {
  id: string;
  tenantId: string;
  name: string;
  website: string | null;
  /** The website's host, worked out by the database ("acme.com"). */
  domain: string | null;
  email: string | null;
  /** The contact person; `phone` is their number. */
  contactName: string;
  phone: string | null;
  gstin: string | null;
  stateCode: string | null;
  /** The import that created it; null when added by hand. */
  importId: string | null;
  customDetails: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

/** A validated import row, ready to insert. */
export interface ImportCompanyData {
  name: string;
  contactName: string;
  website: string | null;
  email: string | null;
  phone: string | null;
  customDetails: Record<string, unknown>;
}

export interface CreateCompanyData {
  tenantId: string;
  name: string;
  contactName: string;
  website: string | null;
  email: string | null;
  phone: string | null;
  gstin?: string | null;
  stateCode?: string | null;
  customDetails: Record<string, unknown>;
  createdBy?: string | null;
}

export interface UpdateCompanyData {
  name?: string;
  contactName?: string;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  gstin?: string | null;
  stateCode?: string | null;
  customDetails?: Record<string, unknown>;
}

/** An existing company that already has this website, email or phone. */
export interface DuplicateCompany {
  id: string;
  name: string;
  matchedOn: 'website' | 'email' | 'phone';
}

/**
 * The keys two companies are compared on, matching the database's unique
 * indexes exactly. The domain expression is the generated `domain` column's.
 * Written with doubled backslashes: a template literal drops a lone one.
 */
const domainKey = (value: SQL) =>
  sql`lower(nullif(regexp_replace(btrim(${value}), '^([a-z][a-z0-9+.-]*://)?(www\\.)?([^/?#:]+).*$', '\\3', 'i'), ''))`;
const emailKey = (value: SQL) => sql`lower(btrim(${value}))`;
const phoneKey = (value: SQL) => sql`regexp_replace(${value}, '\\D', '', 'g')`;

export const companyColumns = {
  id: companies.id,
  tenantId: companies.tenantId,
  name: companies.name,
  website: companies.website,
  domain: companies.domain,
  email: companies.email,
  contactName: companies.contactName,
  phone: companies.phone,
  gstin: companies.gstin,
  stateCode: companies.stateCode,
  importId: companies.importId,
  customDetails: companies.customDetails,
  createdAt: companies.createdAt,
  updatedAt: companies.updatedAt,
};

/** No query here filters by tenant for access: RLS in TenantDb does that. */
@Injectable()
export class CompaniesRepository {
  /**
   * One page, most recently updated first, the id breaking ties. `q` matches
   * name, contact person, website, email or phone; % and _ typed by the user match literally.
   * The total rides along on each row: one round trip.
   */
  async page(
    tx: TenantTx,
    page: number,
    pageSize: number,
    q?: string,
    importId?: string,
  ): Promise<{ items: Company[]; total: number }> {
    const conditions: SQL[] = [];
    if (q) {
      const contains = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      conditions.push(
        or(
          ilike(companies.name, contains),
          ilike(companies.contactName, contains),
          ilike(companies.website, contains),
          ilike(companies.email, contains),
          ilike(companies.phone, contains),
        )!,
      );
    }
    if (importId) conditions.push(eq(companies.importId, importId));
    const where = conditions.length ? and(...conditions) : undefined;
    const rows = await tx
      .select({ ...companyColumns, total: sql<number>`count(*) over ()`.mapWith(Number) })
      .from(companies)
      .where(where)
      .orderBy(desc(companies.updatedAt), desc(companies.createdAt), desc(companies.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    if (rows.length) {
      return { items: rows.map(({ total: _total, ...company }) => company), total: rows[0].total };
    }
    if (page === 1) return { items: [], total: 0 };
    const [{ total }] = await tx.select({ total: count() }).from(companies).where(where);
    return { items: [], total };
  }

  async find(tx: TenantTx, id: string): Promise<Company | null> {
    const [row] = await tx.select(companyColumns).from(companies).where(eq(companies.id, id));
    return row ?? null;
  }

  async findByIds(tx: TenantTx, ids: string[]): Promise<Company[]> {
    if (!ids.length) return [];
    return tx.select(companyColumns).from(companies).where(inArray(companies.id, ids));
  }

  async create(tx: TenantTx, data: CreateCompanyData): Promise<Company> {
    const [row] = await tx.insert(companies).values(data).returning(companyColumns);
    return row;
  }

  async update(tx: TenantTx, id: string, data: UpdateCompanyData): Promise<Company | null> {
    const [row] = await tx
      .update(companies)
      .set(data)
      .where(eq(companies.id, id))
      .returning(companyColumns);
    return row ?? null;
  }

  /** Every company id one import created (selection by import). */
  async idsForImport(tx: TenantTx, importId: string): Promise<string[]> {
    const rows = await tx
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.importId, importId))
      .orderBy(desc(companies.createdAt), desc(companies.id));
    return rows.map((row) => row.id);
  }

  async remove(tx: TenantTx, id: string): Promise<boolean> {
    return (await this.removeMany(tx, [id])) > 0;
  }

  /**
   * Deletes these companies (their opportunities cascade) and lowers each
   * affected import's created count, in one statement. Returns how many went.
   */
  async removeMany(tx: TenantTx, ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    const list = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    );
    const result = await tx.execute<{ deleted: number }>(sql`
      with gone as (
        delete from ${companies} where id = any(array[${list}]::uuid[]) returning import_id
      ),
      per_import as (
        select import_id, count(*)::int as n from gone where import_id is not null group by import_id
      ),
      counts as (
        update ${companyImports} ci
           set created_count = greatest(0, ci.created_count - per_import.n)
          from per_import
         where ci.id = per_import.import_id
        returning ci.id
      )
      select (select count(*) from gone)::int as deleted
    `);
    return result.rows[0]?.deleted ?? 0;
  }

  /**
   * One import chunk in one statement. Each row is matched against the
   * company's existing companies on website domain, email or phone; matches
   * aren't created again, the rest are inserted with `importId`, and the
   * import's counters and stored rows are updated. Null when the import
   * doesn't exist (nothing is written). `existingIds` are the companies the
   * duplicate rows matched, so the Pipeline page can still add them.
   */
  async importRows(
    tx: TenantTx,
    data: {
      tenantId: string;
      importId: string;
      createdBy: string;
      rows: ImportCompanyData[];
      /** Invalid rows, already left out of `rows`. */
      invalid: number;
      /** Rows dropped because an earlier row of this chunk had the same website, email or phone. */
      repeatedInChunk: number;
      /** Every row as received, for the import's stored copy. */
      storedRows: unknown[];
    },
  ): Promise<{ created: number; duplicates: number; existingIds: string[] } | null> {
    const incoming = JSON.stringify(
      data.rows.map((row, ord) => ({
        ord,
        name: row.name,
        contact_name: row.contactName,
        website: row.website,
        email: row.email,
        phone: row.phone,
        custom_details: row.customDetails,
      })),
    );
    const result = await tx.execute<{ found: number; created: number; matched: number; existing_ids: string[] }>(sql`
      with incoming as (
        select r.ord, r.name, r.contact_name, r.website, r.email, r.phone,
               coalesce(r.custom_details, '{}'::jsonb) as custom_details
          from jsonb_to_recordset(${incoming}::jsonb)
            as r(ord int, name text, contact_name text, website text, email text, phone text, custom_details jsonb)
      ),
      imp as (
        select id from ${companyImports} where id = ${data.importId}
      ),
      matched as (
        select i.ord, (
          select c.id from ${companies} c
           where c.tenant_id = ${data.tenantId}
             and (
               (i.website is not null and c.domain = ${domainKey(sql`i.website`)})
               or (i.email is not null and c.email is not null and ${emailKey(sql`c.email`)} = ${emailKey(sql`i.email`)})
               or (${phoneKey(sql`coalesce(i.phone, '')`)} <> '' and ${phoneKey(sql`c.phone`)} = ${phoneKey(sql`i.phone`)})
             )
           order by c.created_at asc, c.id asc
           limit 1
        ) as existing_id
        from incoming i
      ),
      ins as (
        insert into ${companies} (tenant_id, import_id, name, contact_name, website, email, phone, custom_details, created_by)
        select ${data.tenantId}, imp.id, i.name, i.contact_name, i.website, i.email, i.phone, i.custom_details,
               ${data.createdBy}::uuid
          from incoming i
          join matched m on m.ord = i.ord
          cross join imp
         where m.existing_id is null
         order by i.ord
        -- Another import or the form adding the same company at the same moment:
        -- the unique indexes turn it into a skip rather than an error.
        on conflict do nothing
        returning 1
      ),
      counts as (
        update ${companyImports}
           set created_count = created_count + (select count(*) from ins),
               skipped_count = skipped_count + ${data.invalid + data.repeatedInChunk}
                 + ((select count(*) from incoming) - (select count(*) from ins)),
               rows = rows || ${JSON.stringify(data.storedRows)}::jsonb
         where id = (select id from imp)
        returning 1
      )
      select (select count(*) from imp)::int as found,
             (select count(*) from ins)::int as created,
             (select count(*) from incoming)::int as matched,
             coalesce(
               (select json_agg(distinct existing_id) from matched where existing_id is not null),
               '[]'::json
             ) as existing_ids
    `);
    const row = result.rows[0];
    if (!row?.found) return null;
    return {
      created: row.created,
      duplicates: row.matched - row.created + data.repeatedInChunk,
      existingIds: row.existing_ids,
    };
  }

  /**
   * The company (other than `excludeId`) that already has this website
   * domain, email or phone, if any: website first, then email, then phone.
   * The explicit tenant filter lets Postgres use the unique indexes.
   */
  async findDuplicate(
    tx: TenantTx,
    tenantId: string,
    keys: { website: string | null; email: string | null; phone: string | null },
    excludeId?: string,
  ): Promise<DuplicateCompany | null> {
    const checks: { on: DuplicateCompany['matchedOn']; match: SQL }[] = [];
    if (keys.website) {
      checks.push({ on: 'website', match: sql`c.domain = ${domainKey(sql`${keys.website}::text`)}` });
    }
    if (keys.email) {
      checks.push({
        on: 'email',
        match: sql`(c.email is not null and ${emailKey(sql`c.email`)} = ${emailKey(sql`${keys.email}::text`)})`,
      });
    }
    if (keys.phone && keys.phone.replace(/\D/g, '')) {
      checks.push({
        on: 'phone',
        match: sql`${phoneKey(sql`c.phone`)} = ${keys.phone.replace(/\D/g, '')}`,
      });
    }
    if (!checks.length) return null;
    const matchedOn = sql.join(
      checks.map((check) => sql`when ${check.match} then ${check.on}`),
      sql` `,
    );
    const rank = sql.join(
      checks.map((check, index) => sql`when ${check.match} then ${index}`),
      sql` `,
    );
    const result = await tx.execute<{ id: string; name: string; matched_on: DuplicateCompany['matchedOn'] }>(sql`
      select c.id, c.name, case ${matchedOn} end as matched_on
        from ${companies} c
       where c.tenant_id = ${tenantId}
         and (${sql.join(
           checks.map((check) => check.match),
           sql` or `,
         )})
         ${excludeId ? sql`and c.id <> ${excludeId}` : sql``}
       order by case ${rank} end, c.created_at asc, c.id asc
       limit 1
    `);
    const row = result.rows[0];
    return row ? { id: row.id, name: row.name, matchedOn: row.matched_on } : null;
  }

  /** Up to 3 companies with this name (ignoring case and spaces), for a warning. */
  async sameName(
    tx: TenantTx,
    tenantId: string,
    name: string,
    excludeId?: string,
  ): Promise<{ id: string; name: string; domain: string | null }[]> {
    return tx
      .select({ id: companies.id, name: companies.name, domain: companies.domain })
      .from(companies)
      .where(
        and(
          eq(companies.tenantId, tenantId),
          sql`lower(btrim(${companies.name})) = lower(btrim(${name}))`,
          excludeId ? sql`${companies.id} <> ${excludeId}` : undefined,
        ),
      )
      .orderBy(companies.createdAt)
      .limit(3);
  }
}
