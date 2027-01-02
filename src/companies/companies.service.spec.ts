import { ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantDb, TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { CompaniesRepository, Company } from './companies.repository.js';
import { CompaniesService, websiteDomain } from './companies.service.js';

const actor = {
  user: { id: 'u1', role: 'owner' },
  tenant: { id: 't1' },
} as unknown as Actor;
const tx = {} as TenantTx;

const company = (overrides: Partial<Company> = {}): Company => ({
  gstin: null,
  stateCode: null,
  id: 'co1',
  tenantId: 't1',
  name: 'Acme',
  website: 'https://acme.com',
  domain: 'acme.com',
  email: 'hi@acme.com',
  contactName: 'Anu',
  phone: null,
  importId: null,
  customDetails: {},
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe('CompaniesService', () => {
  const run = vi.fn((_tenantId: string, fn: (tx: TenantTx) => Promise<unknown>) => fn(tx));
  const find = vi.fn<CompaniesRepository['find']>();
  const create = vi.fn<CompaniesRepository['create']>();
  const update = vi.fn<CompaniesRepository['update']>();
  const remove = vi.fn<CompaniesRepository['remove']>();
  const findDuplicate = vi.fn<CompaniesRepository['findDuplicate']>();
  const importRows = vi.fn<CompaniesRepository['importRows']>();
  let service: CompaniesService;

  beforeEach(() => {
    vi.clearAllMocks();
    find.mockResolvedValue(company());
    create.mockImplementation(async (_tx, data) => company({ ...data, id: 'co2', domain: null }));
    update.mockImplementation(async (_tx, id, data) => company({ id, ...data }));
    findDuplicate.mockResolvedValue(null);
    service = new CompaniesService(
      { run } as unknown as TenantDb,
      { find, create, update, remove, findDuplicate, importRows } as unknown as CompaniesRepository,
    );
  });

  it('stores blank website, email and phone as null, and records who added it', async () => {
    await service.create(actor, { name: 'Acme', contactName: 'Anu', website: '  ', email: '', phone: ' ' });

    expect(create).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        name: 'Acme',
        contactName: 'Anu',
        website: null,
        email: null,
        phone: null,
        createdBy: 'u1',
      }),
    );
  });

  it('refuses a company whose website domain is already on file, naming it', async () => {
    findDuplicate.mockResolvedValue({ id: 'co1', name: 'Acme', matchedOn: 'website' });

    await expect(service.create(actor, { name: 'Acme Pvt Ltd', contactName: 'Anu', website: 'www.acme.com' })).rejects.toThrow(
      new ConflictException('A company with this website already exists: Acme.'),
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('checks the merged values on edit, skipping the company itself', async () => {
    await service.update(actor, 'co1', { phone: '+91 90000 00000' });

    expect(findDuplicate).toHaveBeenCalledWith(
      tx,
      't1',
      { website: 'https://acme.com', email: 'hi@acme.com', phone: '+91 90000 00000' },
      'co1',
    );
  });

  it('clears a field sent as an empty string', async () => {
    await service.update(actor, 'co1', { website: '' });

    expect(update).toHaveBeenCalledWith(tx, 'co1', expect.objectContaining({ website: null }));
  });

  it('404s when deleting a company that is gone', async () => {
    remove.mockResolvedValue(false);

    await expect(service.remove(actor, 'co9')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('works out the same domain as the database', () => {
    expect(websiteDomain('https://www.Acme.com/about')).toBe('acme.com');
    expect(websiteDomain('acme.com')).toBe('acme.com');
    expect(websiteDomain('http://shop.acme.co.in:8080/x?y')).toBe('shop.acme.co.in');
  });

  it('imports a chunk: skips invalid rows and repeats within the chunk, keeps every row for the record', async () => {
    importRows.mockResolvedValue({ created: 2, duplicates: 0, existingIds: ['co1'] });

    const result = await service.importChunk(actor, {
      importId: 'imp1',
      companies: [
        { name: 'Acme', contactName: 'Anu', website: 'https://www.acme.com' },
        { name: 'Acme again', contactName: 'Anu', website: 'acme.com/contact' },
        { name: '', contactName: 'Anu', email: 'x@y.com' },
        { name: 'Bad site', contactName: 'Anu', website: 'not a site' },
        { name: 'Bad email', contactName: 'Anu', email: 'nope' },
        { name: 'No contact', contactName: '  ', email: 'nc@y.com' },
        { name: 'Beta', contactName: 'Binu', phone: '+91 98470 11201' },
        { name: 'Beta copy', contactName: 'Binu', phone: '9847011201 ' },
      ],
    });

    const call = importRows.mock.calls[0][1];
    expect(call.rows.map((row) => row.name)).toEqual(['Acme', 'Beta', 'Beta copy']);
    expect(call.rows[1].contactName).toBe('Binu');
    // No name, a bad website, a bad email, and a blank contact person.
    expect(call.invalid).toBe(4);
    // "Beta copy" has other digits (no +91), so only "Acme again" repeats.
    expect(call.repeatedInChunk).toBe(1);
    expect(call.storedRows).toHaveLength(8);
    expect(call.createdBy).toBe('u1');
    expect(result).toEqual({ created: 2, skipped: 4, duplicates: 0, existingCompanyIds: ['co1'] });
  });

  it('refuses a chunk for an import that does not exist', async () => {
    importRows.mockResolvedValue(null);

    await expect(
      service.importChunk(actor, { importId: 'gone', companies: [{ name: 'Acme' }] }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
