import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantDb, TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { AuthUser } from '../users/user.types.js';
import type { AccessRepository } from './access.repository.js';
import { AccessService } from './access.service.js';
import type { AccessItem } from './access.types.js';

const item = (key: string, parentKey: string | null = null): AccessItem => ({
  id: `id-${key}`,
  key,
  label: key,
  kind: parentKey ? 'action' : 'menu',
  parentKey,
  sortOrder: 10,
  isActive: true,
});

const CATALOGUE = [item('clients'), item('crm'), item('crm.actions', 'crm'), item('crm.assign', 'crm')];

const user = (role: AuthUser['role']): AuthUser => ({
  id: 'u2',
  email: 'a@b.co',
  fullName: 'A',
  tenantId: 't1',
  role,
  isPlatformAdmin: false,
  isActive: true,
  emailVerified: true,
  lastLoginAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

const owner: Actor = {
  user: user('owner'),
  tenant: { id: 't1', name: 'Acme', status: 'active', plan: 'free', createdAt: new Date() },
};

describe('AccessService', () => {
  const tx = {} as TenantTx;
  const listActive = vi.fn<AccessRepository['listActive']>();
  const keysForRole = vi.fn<AccessRepository['keysForRole']>();
  const roleSummaries = vi.fn<AccessRepository['roleSummaries']>();
  const replaceForRole = vi.fn<AccessRepository['replaceForRole']>();
  const run = vi.fn((_tenantId: string, fn: (tx: TenantTx) => Promise<unknown>) => fn(tx));
  let service: AccessService;

  beforeEach(() => {
    vi.clearAllMocks();
    listActive.mockResolvedValue(CATALOGUE);
    roleSummaries.mockResolvedValue([
      { role: 'owner', keys: [], memberCount: 1 },
      { role: 'manager', keys: ['crm'], memberCount: 2 },
      { role: 'staff', keys: [], memberCount: 5 },
    ]);
    replaceForRole.mockResolvedValue(undefined);
    service = new AccessService(
      { listActive, keysForRole, roleSummaries, replaceForRole } as unknown as AccessRepository,
      { run } as unknown as TenantDb,
    );
  });

  it('gives owners every active key without reading roles', async () => {
    await expect(service.keysFor(user('owner'))).resolves.toEqual(CATALOGUE.map((i) => i.key));
    expect(keysForRole).not.toHaveBeenCalled();
  });

  it("gives managers and staff their role's keys in their company", async () => {
    keysForRole.mockResolvedValue(['crm', 'crm.assign']);

    await expect(service.keysFor(user('staff'))).resolves.toEqual(['crm', 'crm.assign']);
    expect(run).toHaveBeenCalledWith('t1', expect.any(Function));
    expect(keysForRole).toHaveBeenCalledWith(tx, 'staff');
  });

  it('shows the Owner card locked with every key', async () => {
    const { roles } = await service.roles(owner);

    expect(roles[0]).toEqual({ role: 'owner', keys: CATALOGUE.map((i) => i.key), memberCount: 1, locked: true });
    expect(roles[1]).toEqual({ role: 'manager', keys: ['crm'], memberCount: 2, locked: false });
  });

  it("replaces a role's list with the chosen items", async () => {
    await service.setRole(owner, 'staff', ['crm', 'crm.actions', ' crm ']);

    expect(replaceForRole).toHaveBeenCalledWith(tx, {
      tenantId: 't1',
      role: 'staff',
      itemIds: ['id-crm', 'id-crm.actions'],
      grantedBy: 'u2',
    });
  });

  it('refuses an action without its menu', async () => {
    await expect(service.setRole(owner, 'manager', ['crm.assign'])).rejects.toBeInstanceOf(BadRequestException);
    expect(replaceForRole).not.toHaveBeenCalled();
  });

  it('refuses an Actions-tab card without See the Actions tab', async () => {
    await expect(service.setRole(owner, 'manager', ['crm', 'crm.assign'])).rejects.toThrow(
      'crm.assign needs crm.actions',
    );
    expect(replaceForRole).not.toHaveBeenCalled();
  });

  it('refuses unknown keys, the Owner role and unknown roles', async () => {
    await expect(service.setRole(owner, 'staff', ['nope'])).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setRole(owner, 'owner', [])).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setRole(owner, 'admin', [])).rejects.toBeInstanceOf(BadRequestException);
    expect(replaceForRole).not.toHaveBeenCalled();
  });

  it('allows an empty list', async () => {
    await service.setRole(owner, 'staff', []);
    expect(replaceForRole).toHaveBeenCalledWith(tx, expect.objectContaining({ itemIds: [] }));
  });
});
