import { Injectable, NotFoundException } from '@nestjs/common';
import { TenantDb } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { CompanyImport, CompanyImportSummary } from './company-imports.repository.js';
import { CompanyImportsRepository } from './company-imports.repository.js';
import type { CreateCompanyImportDto, ImportNameDto, SearchImportsQuery } from './dto/company-imports.dto.js';

/** Import records inside the actor's own company (all through TenantDb). */
@Injectable()
export class CompanyImportsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly imports: CompanyImportsRepository,
  ) {}

  create(actor: Actor, dto: CreateCompanyImportDto): Promise<CompanyImportSummary> {
    return this.tenantDb.run(actor.tenant.id, (tx) =>
      this.imports.create(tx, {
        tenantId: actor.tenant.id,
        name: dto.name,
        fileName: dto.fileName,
        rowCount: dto.rowCount,
        createdBy: actor.user.id,
      }),
    );
  }

  list(actor: Actor): Promise<CompanyImportSummary[]> {
    return this.tenantDb.run(actor.tenant.id, (tx) => this.imports.list(tx));
  }

  /** A page of imports for the selection menu: searchable, newest first. */
  async search(actor: Actor, query: SearchImportsQuery) {
    const { items, total } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.imports.search(tx, query),
    );
    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
      hasMore: query.page * query.pageSize < total,
    };
  }

  async get(actor: Actor, id: string): Promise<CompanyImport> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const row = await this.imports.find(tx, id);
      if (!row) throw new NotFoundException('Import not found');
      return row;
    });
  }

  rename(actor: Actor, id: string, dto: ImportNameDto): Promise<CompanyImportSummary> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const row = await this.imports.rename(tx, id, dto.name);
      if (!row) throw new NotFoundException('Import not found');
      return row;
    });
  }

  deleteCompanyChunk(actor: Actor, id: string, limit: number) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const result = await this.imports.deleteCompanyChunk(tx, id, limit);
      if (!result) throw new NotFoundException('Import not found');
      return result;
    });
  }

  async remove(actor: Actor, id: string): Promise<number> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const deleted = await this.imports.removeWithCompanies(tx, id);
      if (deleted === null) throw new NotFoundException('Import not found');
      return deleted;
    });
  }
}
