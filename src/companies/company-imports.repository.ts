import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, gt, ilike, or, sql, type SQL } from 'drizzle-orm';
import type { CompanyImportRow } from '../db/schema.js';
import { companyImports, companies } from '../db/schema.js';
import type { TenantTx } from '../db/tenant-db.js';

/** What the import list and the create response expose: never the rows. */
export interface CompanyImportSummary {
  id: string;
  name: string;
  fileName: string;
  rowCount: number;
  createdCount: number;
  skippedCount: number;
  createdAt: Date;
}

/** The detail view adds the stored raw payload. */
export interface CompanyImport extends CompanyImportSummary {
  rows: CompanyImportRow[];
}

export interface CreateCompanyImportData {
  tenantId: string;
  name: string;
  fileName: string;
  rowCount: number;
  createdBy: string;
}

const summaryColumns = {
  id: companyImports.id,
  name: companyImports.name,
  fileName: companyImports.fileName,
  rowCount: companyImports.rowCount,
  createdCount: companyImports.createdCount,
  skippedCount: companyImports.skippedCount,
  createdAt: companyImports.createdAt,
};

/** Imports of the company the transaction is scoped to (RLS does the tenant filtering). */
@Injectable()
export class CompanyImportsRepository {
  async create(tx: TenantTx, data: CreateCompanyImportData): Promise<CompanyImportSummary> {
    const [row] = await tx
      .insert(companyImports)
      .values({ ...data, rows: [] })
      .returning(summaryColumns);
    return row;
  }

  /** Newest first; ids break ties so two imports cannot swap order. */
  async list(tx: TenantTx): Promise<CompanyImportSummary[]> {
    return tx
      .select(summaryColumns)
      .from(companyImports)
      .orderBy(desc(companyImports.createdAt), desc(companyImports.id));
  }

  /** One page of imports, newest first, matching the name or file name. */
  async search(
    tx: TenantTx,
    options: { q?: string; page: number; pageSize: number; withCompanies: boolean },
  ): Promise<{ items: CompanyImportSummary[]; total: number }> {
    const conditions: SQL[] = [];
    const term = options.q?.trim();
    if (term) {
      // % and _ in the search are literal characters, not wildcards.
      const pattern = `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      conditions.push(or(ilike(companyImports.name, pattern), ilike(companyImports.fileName, pattern))!);
    }
    if (options.withCompanies) conditions.push(gt(companyImports.createdCount, 0));
    const where = conditions.length ? and(...conditions) : undefined;

    const [items, [{ total }]] = await Promise.all([
      tx
        .select(summaryColumns)
        .from(companyImports)
        .where(where)
        .orderBy(desc(companyImports.createdAt), desc(companyImports.id))
        .limit(options.pageSize)
        .offset((options.page - 1) * options.pageSize),
      tx.select({ total: count() }).from(companyImports).where(where),
    ]);
    return { items, total };
  }

  async find(tx: TenantTx, id: string): Promise<CompanyImport | null> {
    const [row] = await tx
      .select({ ...summaryColumns, rows: companyImports.rows })
      .from(companyImports)
      .where(eq(companyImports.id, id));
    return row ?? null;
  }

  async rename(tx: TenantTx, id: string, name: string): Promise<CompanyImportSummary | null> {
    const [row] = await tx
      .update(companyImports)
      .set({ name })
      .where(eq(companyImports.id, id))
      .returning(summaryColumns);
    return row ?? null;
  }

  /** Manual company deletes lower the import's created count, never below zero. */
  async decrementCreated(tx: TenantTx, id: string, amount: number): Promise<void> {
    await tx
      .update(companyImports)
      .set({ createdCount: sql`greatest(0, ${companyImports.createdCount} - ${amount})` })
      .where(eq(companyImports.id, id));
  }

  /**
   * One client-driven delete batch, in one statement: up to `limit` of the
   * import's companies go, the import's created count drops to match (so it stays
   * right if the client loop stops partway), and the count left comes back.
   * Null when the import doesn't exist.
   */
  async deleteCompanyChunk(
    tx: TenantTx,
    id: string,
    limit: number,
  ): Promise<{ deleted: number; remaining: number } | null> {
    // Every part of the statement sees the rows as they were before it, so
    // "remaining" is the count before minus what this batch deleted.
    const result = await tx.execute<{ deleted: number; remaining: number }>(sql`
      with imp as (
        select id from ${companyImports} where id = ${id}
      ),
      gone as (
        delete from ${companies}
         where id in (select id from ${companies} where import_id = (select id from imp) limit ${limit})
        returning 1
      ),
      counts as (
        update ${companyImports}
           set created_count = greatest(0, created_count - (select count(*) from gone))
         where id = (select id from imp)
        returning 1
      )
      select (select count(*) from gone)::int as deleted,
             ((select count(*) from ${companies} where import_id = imp.id) - (select count(*) from gone))::int as remaining
        from imp
    `);
    return result.rows[0] ?? null;
  }

  /**
   * Deletes the import and any companies still linked to it, in one statement
   * (the page clears big imports in chunks first, so few are usually left).
   * Null when the import doesn't exist; otherwise how many companies went.
   */
  async removeWithCompanies(tx: TenantTx, id: string): Promise<number | null> {
    // The companies -> import foreign key acts at the end of the statement, by
    // which time the linked companies are already gone.
    const result = await tx.execute<{ deleted: number }>(sql`
      with gone as (
        delete from ${companies} where import_id = ${id} returning 1
      ),
      imp as (
        delete from ${companyImports} where id = ${id} returning 1
      )
      select (select count(*) from gone)::int as deleted
       where exists (select 1 from imp)
    `);
    return result.rows[0]?.deleted ?? null;
  }

}
