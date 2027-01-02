import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { isUniqueViolation } from '../db/errors.js';
import type { TenantTx } from '../db/tenant-db.js';
import { TenantDb } from '../db/tenant-db.js';
import { taxDetails } from '../organisation/tax-details.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { normalizeContact } from '../clients/clients.service.js';
import {
  type Company,
  type CreateCompanyData,
  type DuplicateCompany,
  type ImportCompanyData,
  CompaniesRepository,
} from './companies.repository.js';
import type { CompanyImportRow } from '../db/schema.js';
import {
  WEBSITE_RE,
  type CreateCompanyDto,
  type DeleteCompaniesDto,
  type ImportCompaniesDto,
  type UpdateCompanyDto,
} from './dto/companies.dto.js';

const EMAIL_RE = /^\S+@\S+\.\S+$/;

/** The same host the database's `domain` column works out: "https://www.Acme.com/x" → "acme.com". */
export const websiteDomain = (website: string): string | null =>
  website
    .trim()
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)?(www\.)?([^/?#:]+).*$/i, '$3')
    .toLowerCase() || null;

/** "A company with this website already exists: Acme." */
export const companyDuplicateMessage = (duplicate: DuplicateCompany) =>
  `A company with this ${duplicate.matchedOn === 'phone' ? 'phone number' : duplicate.matchedOn} already exists: ${duplicate.name}.`;

const RACE_MESSAGE = 'A company with this website, email or phone number already exists.';

/** Companies inside the actor's own company (all through TenantDb). Part 7. */
@Injectable()
export class CompaniesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly companies: CompaniesRepository,
  ) {}

  async list(actor: Actor, page: number, pageSize: number, q?: string, importId?: string) {
    const { items, total } = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.companies.page(tx, page, pageSize, q, importId),
    );
    return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
  }

  get(actor: Actor, id: string): Promise<Company> {
    return this.tenantDb.run(actor.tenant.id, (tx) => this.findOrFail(tx, id));
  }

  /** Same name is allowed (branches, different firms): the form only warns. */
  similar(actor: Actor, name: string, excludeId?: string) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => ({
      items: await this.companies.sameName(tx, actor.tenant.id, name, excludeId),
    }));
  }

  /** A business already on file (same website domain, email or phone) is refused with 409, naming it. */
  async create(actor: Actor, dto: CreateCompanyDto): Promise<Company> {
    try {
      return await this.tenantDb.run(actor.tenant.id, (tx) => this.createIn(tx, actor, dto));
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(RACE_MESSAGE);
      throw error;
    }
  }

  /**
   * Creates a company inside the caller's transaction: the CRM's Add
   * opportunity form creates the company and its deal together.
   */
  async createIn(tx: TenantTx, actor: Actor, dto: CreateCompanyDto): Promise<Company> {
    const data: CreateCompanyData = {
      tenantId: actor.tenant.id,
      name: dto.name,
      contactName: dto.contactName,
      website: normalizeContact(dto.website),
      email: normalizeContact(dto.email),
      phone: normalizeContact(dto.phone),
      ...taxDetails(dto),
      customDetails: { ...dto.customDetails },
      createdBy: actor.user.id,
    };
    const duplicate = await this.companies.findDuplicate(tx, actor.tenant.id, data);
    if (duplicate) throw new ConflictException(companyDuplicateMessage(duplicate));
    return this.companies.create(tx, data);
  }

  async update(actor: Actor, id: string, dto: UpdateCompanyDto): Promise<Company> {
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const target = await this.findOrFail(tx, id);
        const pick = (value: string | undefined, current: string | null) =>
          value === undefined ? current : normalizeContact(value);
        const keys = {
          website: pick(dto.website, target.website),
          email: pick(dto.email, target.email),
          phone: pick(dto.phone, target.phone),
        };
        const duplicate = await this.companies.findDuplicate(tx, actor.tenant.id, keys, id);
        if (duplicate) throw new ConflictException(companyDuplicateMessage(duplicate));
        return (await this.companies.update(tx, id, {
          ...keys,
          ...taxDetails(dto, target),
          ...(dto.name === undefined ? {} : { name: dto.name }),
          ...(dto.contactName === undefined ? {} : { contactName: dto.contactName }),
          ...(dto.customDetails === undefined ? {} : { customDetails: { ...dto.customDetails } }),
        }))!;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(RACE_MESSAGE);
      throw error;
    }
  }

  idsForImport(actor: Actor, importId: string): Promise<string[]> {
    return this.tenantDb.run(actor.tenant.id, (tx) => this.companies.idsForImport(tx, importId));
  }

  /**
   * One chunk of a registered import, in one statement. Rows with no name, no
   * contact person, a website that isn't one, or a bad email are skipped as invalid. Rows whose
   * website domain, email or phone is already on file (or on an earlier row of
   * this chunk) are skipped as duplicates. `existingCompanyIds` are the
   * companies those duplicates matched, so the Pipeline page's Import data can
   * still add them as opportunities.
   */
  async importChunk(actor: Actor, dto: ImportCompaniesDto) {
    const storedRows: CompanyImportRow[] = [];
    const rows: ImportCompanyData[] = [];
    const seen = { domain: new Set<string>(), email: new Set<string>(), phone: new Set<string>() };
    let invalid = 0;
    let repeatedInChunk = 0;
    for (const row of dto.companies) {
      const name = row.name?.trim();
      const contactName = row.contactName?.trim() || null;
      const website = normalizeContact(row.website);
      const email = normalizeContact(row.email)?.toLowerCase() ?? null;
      const phone = normalizeContact(row.phone);
      const customDetails = { ...row.customDetails };
      storedRows.push({ name: name ?? '', contactName, website, email, phone, customDetails });
      if (!name || !contactName || (website && !WEBSITE_RE.test(website)) || (email && !EMAIL_RE.test(email))) {
        invalid += 1;
        continue;
      }
      const keys = {
        domain: website ? websiteDomain(website) : null,
        email,
        phone: phone?.replace(/\D/g, '') || null,
      };
      if (
        (keys.domain && seen.domain.has(keys.domain)) ||
        (keys.email && seen.email.has(keys.email)) ||
        (keys.phone && seen.phone.has(keys.phone))
      ) {
        repeatedInChunk += 1;
        continue;
      }
      if (keys.domain) seen.domain.add(keys.domain);
      if (keys.email) seen.email.add(keys.email);
      if (keys.phone) seen.phone.add(keys.phone);
      rows.push({ name, contactName, website, email, phone, customDetails });
    }

    const result = await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.companies.importRows(tx, {
        tenantId: actor.tenant.id,
        importId: dto.importId,
        createdBy: actor.user.id,
        rows,
        invalid,
        repeatedInChunk,
        storedRows,
      }),
    );
    if (!result) throw new NotFoundException('Import not found');
    return {
      created: result.created,
      skipped: invalid,
      duplicates: result.duplicates,
      existingCompanyIds: result.existingIds,
    };
  }

  /** Deleting a company deletes its opportunities too (foreign key cascade). */
  async remove(actor: Actor, id: string): Promise<void> {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      if (!(await this.companies.remove(tx, id))) throw new NotFoundException('Company not found');
    });
  }

  removeMany(actor: Actor, dto: DeleteCompaniesDto) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => ({
      deleted: await this.companies.removeMany(tx, dto.ids),
    }));
  }

  private async findOrFail(tx: TenantTx, id: string): Promise<Company> {
    const company = await this.companies.find(tx, id);
    if (!company) throw new NotFoundException('Company not found');
    return company;
  }
}
