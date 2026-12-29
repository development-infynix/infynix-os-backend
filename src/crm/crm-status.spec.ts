import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientsRepository } from '../clients/clients.repository.js';
import type { CompaniesRepository } from '../companies/companies.repository.js';
import type { TenantDb, TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { CrmRepository } from './crm.repository.js';
import { CrmService } from './crm.service.js';

/* Deal statuses chosen by hand (docs/crm-statuses.md). */

const owner: Actor = {
  user: {
    id: 'u1',
    email: 'owner@acme.test',
    fullName: 'Owner',
    tenantId: 't1',
    role: 'owner',
    isPlatformAdmin: false,
    isActive: true,
    emailVerified: true,
    lastLoginAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  tenant: { id: 't1', name: 'Acme', status: 'active', plan: 'free', createdAt: new Date() },
};
const staff: Actor = { ...owner, user: { ...owner.user, id: 'u2', role: 'staff' } };

type Context = NonNullable<Awaited<ReturnType<CrmRepository['statusContext']>>>;
const context = (overrides: Partial<Context> = {}): Context => ({
  pipelineId: 'p1',
  ownerId: 'u2',
  kind: 'client',
  status: 'active',
  permissions: {},
  hasFollowup: false,
  member: true,
  ...overrides,
});

describe('CrmService.setStatus', () => {
  const tx = {} as TenantTx;
  const run = vi.fn((_t: string, fn: (tx: TenantTx) => Promise<unknown>) => fn(tx));
  const statusContext = vi.fn<CrmRepository['statusContext']>();
  const setStatus = vi.fn<CrmRepository['setStatus']>();
  let service: CrmService;

  beforeEach(() => {
    vi.clearAllMocks();
    statusContext.mockResolvedValue(context());
    setStatus.mockResolvedValue(true);
    service = new CrmService(
      { run } as unknown as TenantDb,
      { statusContext, setStatus } as unknown as CrmRepository,
      {} as ClientsRepository,
      {} as CompaniesRepository,
    );
  });

  it('saves a status the assignee may choose', async () => {
    await expect(service.setStatus(staff, 'd1', 'won', undefined)).resolves.toEqual({ status: 'won', statusReason: null });
    expect(setStatus).toHaveBeenCalledWith(tx, 'd1', 'active', 'won', null, 'u2');
  });

  it('needs a reason for lost and disqualified, and refuses one elsewhere', async () => {
    await expect(service.setStatus(staff, 'd1', 'lost', '  ')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setStatus(staff, 'd1', 'disqualified', 'Spam')).resolves.toEqual({
      status: 'disqualified',
      statusReason: 'Spam',
    });
    await expect(service.setStatus(staff, 'd1', 'on_hold', 'later')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is locked while a follow-up is open (Q11)', async () => {
    statusContext.mockResolvedValue(context({ hasFollowup: true }));
    await expect(service.setStatus(staff, 'd1', 'won', undefined)).rejects.toBeInstanceOf(ConflictException);
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('follows the pipeline toggles for assignees, not for the Owner (Q14)', async () => {
    statusContext.mockResolvedValue(context({ permissions: { won: false }, ownerId: 'u2' }));
    await expect(service.setStatus(staff, 'd1', 'won', undefined)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.setStatus(owner, 'd1', 'won', undefined)).resolves.toMatchObject({ status: 'won' });
  });

  it('only reopens a closed deal, to Reopened, with an optional reason (Q7)', async () => {
    statusContext.mockResolvedValue(context({ status: 'lost' }));
    await expect(service.setStatus(staff, 'd1', 'active', undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setStatus(staff, 'd1', 'reopen', 'came back')).resolves.toEqual({
      status: 'reopened',
      statusReason: 'came back',
    });
    statusContext.mockResolvedValue(context({ status: 'lost', permissions: { reopen: false } }));
    await expect(service.setStatus(staff, 'd1', 'reopen', undefined)).rejects.toBeInstanceOf(ForbiddenException);
    statusContext.mockResolvedValue(context());
    await expect(service.setStatus(staff, 'd1', 'reopen', undefined)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps Qualified for opportunities', async () => {
    await expect(service.setStatus(owner, 'd1', 'qualified', undefined)).rejects.toBeInstanceOf(BadRequestException);
    statusContext.mockResolvedValue(context({ kind: 'company' }));
    await expect(service.setStatus(owner, 'd1', 'qualified', undefined)).resolves.toMatchObject({ status: 'qualified' });
  });

  it("hides deals the person can't see", async () => {
    statusContext.mockResolvedValue(context({ ownerId: 'someone-else' }));
    await expect(service.setStatus(staff, 'd1', 'won', undefined)).rejects.toBeInstanceOf(NotFoundException);
    statusContext.mockResolvedValue(context({ member: false }));
    await expect(service.setStatus(staff, 'd1', 'won', undefined)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reports a change made meanwhile', async () => {
    setStatus.mockResolvedValue(false);
    await expect(service.setStatus(staff, 'd1', 'won', undefined)).rejects.toBeInstanceOf(ConflictException);
  });
});
