import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrmRepository } from '../crm/crm.repository.js';
import type { TenantDb, TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type { DealPaymentContext, PaymentRule, PaymentRow, PaymentsRepository } from './payments.repository.js';
import { addDays, buildDealPayments, csvCell, cycleDueDate, paymentsCsv, PaymentsService } from './payments.service.js';

const actor: Actor = {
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
const staff: Actor = { ...actor, user: { ...actor.user, id: 'u2', role: 'staff' } };
const tx = {} as TenantTx;

const rule = (overrides: Partial<PaymentRule> = {}): PaymentRule => ({
  id: 'r1',
  pipelineId: 'p1',
  title: 'Retainer',
  amount: '5000.00',
  method: 'any',
  cycleCount: 3,
  cycleDays: 30,
  anchor: 'pipeline',
  startDate: '2026-12-01',
  status: 'active',
  remarks: null,
  createdBy: 'u1',
  createdByName: 'Owner',
  createdAt: '2026-12-01T00:00:00Z',
  archivedAt: null,
  archivedByName: null,
  ...overrides,
});

const context = (overrides: Partial<DealPaymentContext> = {}): DealPaymentContext => ({
  dealId: 'd1',
  pipelineId: 'p1',
  ownerId: 'u2',
  today: '2026-12-28',
  rule: rule(),
  anchor: '2026-12-01',
  paidCycles: [],
  status: 'due',
  ...overrides,
});

const payment = (overrides: Partial<PaymentRow> = {}): PaymentRow => ({
  id: 'pay1',
  dealId: 'd1',
  clientId: 'c1',
  companyId: null,
  pipelineId: 'p1',
  pipelineName: 'Sales',
  subjectName: 'Acme',
  ruleId: 'r1',
  cycleNo: 1,
  cycleCount: 3,
  title: 'Retainer',
  amount: '5000.00',
  method: 'upi',
  reference: null,
  paidOn: '2026-12-02',
  remarks: null,
  recordedBy: 'u1',
  recordedByName: 'Owner',
  createdAt: '2026-12-02T00:00:00Z',
  voidedAt: null,
  voidedByName: null,
  voidReason: null,
  ...overrides,
});

describe('schedule dates', () => {
  it('adds calendar days across months and leap years', () => {
    expect(addDays('2026-12-01', 30)).toBe('2026-12-31');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('puts cycle n at anchor + (n - 1) × cycle days', () => {
    expect(cycleDueDate('2026-12-01', 30, 1)).toBe('2026-12-01');
    expect(cycleDueDate('2026-12-01', 30, 3)).toBe('2027-01-30');
  });
});

describe('payments CSV', () => {
  it('quotes commas, quotes and newlines, and defuses formulas', () => {
    expect(csvCell('Acme, Inc')).toBe('"Acme, Inc"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(null)).toBe('');
    expect(csvCell(3)).toBe('3');
  });

  it('has a header, one row per payment, and marks voided ones', () => {
    const csv = paymentsCsv([payment(), payment({ id: 'pay2', voidedAt: '2026-12-29T00:00:00Z', voidReason: 'typo' })]);
    const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Payment ID,Paid on,Client / company');
    expect(lines[1]).toContain(',Recorded,');
    expect(lines[2]).toContain(',Voided,');
    expect(lines[2]).toContain('typo');
  });
});

describe('buildDealPayments', () => {
  it('lists the cycles with the payment that filled each, and skips voided ones', () => {
    const view = buildDealPayments(context(), [
      payment({ id: 'a', cycleNo: 1 }),
      payment({ id: 'b', cycleNo: 2, voidedAt: '2026-12-10T00:00:00Z', voidReason: 'typo' }),
      payment({ id: 'c', ruleId: null, cycleNo: null, amount: '250.50' }),
    ]);
    expect(view.cycles).toEqual([
      { cycleNo: 1, dueDate: '2026-12-01', paymentId: 'a' },
      { cycleNo: 2, dueDate: '2026-12-31', paymentId: null },
      { cycleNo: 3, dueDate: '2027-01-30', paymentId: null },
    ]);
    expect(view.nextCycleNo).toBe(2);
    expect(view.totalReceived).toBe('5250.50');
  });

  it('pages the cycles 6 at a time, opening on the first unpaid one', () => {
    const long = context({ rule: rule({ cycleCount: 20 }) });
    const paid = Array.from({ length: 8 }, (_, i) => payment({ id: `p${i + 1}`, cycleNo: i + 1 }));
    const view = buildDealPayments(long, paid);
    expect(view).toMatchObject({ cyclePage: 2, cyclePages: 4, paidCount: 8, nextCycleNo: 9 });
    expect(view.cycles.map((cycle) => cycle.cycleNo)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(buildDealPayments(long, paid, 4).cycles.map((cycle) => cycle.cycleNo)).toEqual([19, 20]);
    expect(buildDealPayments(long, paid, 9).cyclePage).toBe(4);
  });

  it('has no cycles without a rule', () => {
    const view = buildDealPayments(context({ rule: null, anchor: null }), []);
    expect(view.cycles).toEqual([]);
    expect(view.nextCycleNo).toBeNull();
    expect(view.totalReceived).toBe('0.00');
  });
});

describe('PaymentsService', () => {
  const run = vi.fn((_tenantId: string, fn: (tx: TenantTx) => Promise<unknown>) => fn(tx));
  const dealContext = vi.fn<PaymentsRepository['dealContext']>();
  const insertPayment = vi.fn<PaymentsRepository['insertPayment']>();
  const activeRule = vi.fn<PaymentsRepository['activeRule']>();
  const ruleHasPayments = vi.fn<PaymentsRepository['ruleHasPayments']>();
  const insertRule = vi.fn<PaymentsRepository['insertRule']>();
  const updateRule = vi.fn<PaymentsRepository['updateRule']>();
  const archiveRule = vi.fn<PaymentsRepository['archiveRule']>();
  const insertRuleLog = vi.fn<PaymentsRepository['insertRuleLog']>();
  const findPayment = vi.fn<PaymentsRepository['findPayment']>();
  const voidPayment = vi.fn<PaymentsRepository['voidPayment']>();
  const findPipeline = vi.fn<CrmRepository['findPipeline']>();
  const isPipelineMember = vi.fn<CrmRepository['isPipelineMember']>();

  const service = new PaymentsService(
    { run } as unknown as TenantDb,
    {
      dealContext,
      insertPayment,
      activeRule,
      ruleHasPayments,
      insertRule,
      updateRule,
      archiveRule,
      insertRuleLog,
      findPayment,
      voidPayment,
    } as unknown as PaymentsRepository,
    { findPipeline, isPipelineMember } as unknown as CrmRepository,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    dealContext.mockResolvedValue(context());
    insertPayment.mockResolvedValue('new');
    isPipelineMember.mockResolvedValue(true);
    findPipeline.mockResolvedValue({
      id: 'p1',
      tenantId: 't1',
      name: 'Sales',
      kind: 'client',
      position: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  describe('record', () => {
    it('fills the first unpaid cycle with the rule’s title and amount', async () => {
      dealContext.mockResolvedValue(context({ paidCycles: [1] }));
      await service.record(actor, 'd1', { method: 'upi' });
      expect(insertPayment).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ ruleId: 'r1', cycleNo: 2, title: 'Retainer', amount: '5000.00', method: 'upi', paidOn: '2026-12-28' }),
      );
    });

    it('allows paying a later cycle early (P6)', async () => {
      await service.record(actor, 'd1', { method: 'cash', cycleNo: 3 });
      expect(insertPayment).toHaveBeenCalledWith(tx, expect.objectContaining({ cycleNo: 3 }));
    });

    it('refuses a cycle that is already paid, or beyond the rule', async () => {
      dealContext.mockResolvedValue(context({ paidCycles: [1] }));
      await expect(service.record(actor, 'd1', { method: 'upi', cycleNo: 1 })).rejects.toBeInstanceOf(ConflictException);
      await expect(service.record(actor, 'd1', { method: 'upi', cycleNo: 4 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses when every cycle is paid', async () => {
      dealContext.mockResolvedValue(context({ paidCycles: [1, 2, 3] }));
      await expect(service.record(actor, 'd1', { method: 'upi' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('turns a concurrent payment of the same cycle into cycle_paid', async () => {
      insertPayment.mockRejectedValue(Object.assign(new Error('dup'), { code: '23505' }));
      await expect(service.record(actor, 'd1', { method: 'upi' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('needs the method when the rule takes any, and only the rule’s method otherwise', async () => {
      await expect(service.record(actor, 'd1', {})).rejects.toBeInstanceOf(BadRequestException);
      dealContext.mockResolvedValue(context({ rule: rule({ method: 'bank_transfer' }) }));
      await expect(service.record(actor, 'd1', { method: 'cash' })).rejects.toBeInstanceOf(BadRequestException);
      await service.record(actor, 'd1', {});
      expect(insertPayment).toHaveBeenCalledWith(tx, expect.objectContaining({ method: 'bank_transfer' }));
    });

    it('refuses free-form fields under a rule', async () => {
      await expect(service.record(actor, 'd1', { method: 'upi', amount: 10 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('records a free-form payment with no rule (P4)', async () => {
      dealContext.mockResolvedValue(context({ rule: null, anchor: null }));
      await service.record(actor, 'd1', { title: 'Setup', amount: 1200.5, method: 'card', paidOn: '2026-12-20' });
      expect(insertPayment).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ ruleId: null, cycleNo: null, title: 'Setup', amount: '1200.50', paidOn: '2026-12-20' }),
      );
      await expect(service.record(actor, 'd1', { title: 'Setup', method: 'card' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a date in the future', async () => {
      await expect(service.record(actor, 'd1', { method: 'upi', paidOn: '2026-12-29' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('lets staff record only on their own deals in pipelines they can open', async () => {
      await service.record(staff, 'd1', { method: 'upi' });
      dealContext.mockResolvedValue(context({ ownerId: 'someone-else' }));
      await expect(service.record(staff, 'd1', { method: 'upi' })).rejects.toBeInstanceOf(NotFoundException);
      dealContext.mockResolvedValue(context());
      isPipelineMember.mockResolvedValue(false);
      await expect(service.record(staff, 'd1', { method: 'upi' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('saveRule', () => {
    const dto = {
      title: 'Retainer',
      amount: 5000,
      method: 'any' as const,
      cycleCount: 3,
      cycleDays: 30,
      startDate: '2026-12-01',
    };

    it('sets the due dates from the type: recurring on the pipeline cycle, one-time from joining', async () => {
      activeRule.mockResolvedValueOnce(null).mockResolvedValueOnce(rule());
      await service.saveRule(actor, 'p1', dto);
      expect(insertRule).toHaveBeenLastCalledWith(tx, 'p1', expect.objectContaining({ anchor: 'pipeline' }), 'u1');
      activeRule.mockResolvedValueOnce(null).mockResolvedValueOnce(rule());
      await service.saveRule(actor, 'p1', { ...dto, cycleCount: 1 });
      expect(insertRule).toHaveBeenLastCalledWith(tx, 'p1', expect.objectContaining({ anchor: 'deal_joined' }), 'u1');
    });

    it('creates the first rule', async () => {
      activeRule.mockResolvedValueOnce(null).mockResolvedValueOnce(rule());
      insertRule.mockResolvedValueOnce('r1');
      await service.saveRule(actor, 'p1', dto);
      expect(insertRule).toHaveBeenCalledWith(tx, 'p1', expect.objectContaining({ amount: '5000.00' }), 'u1');
      expect(insertRuleLog).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'created', ruleId: 'r1' }));
    });

    it('edits what it’s for and the remarks in place, and logs the change', async () => {
      activeRule.mockResolvedValue(rule());
      await service.saveRule(actor, 'p1', { ...dto, title: 'Monthly retainer', remarks: 'Net 7' });
      expect(updateRule).toHaveBeenCalled();
      expect(archiveRule).not.toHaveBeenCalled();
      expect(insertRuleLog).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'edited',
          details: expect.objectContaining({
            changes: { title: { from: 'Retainer', to: 'Monthly retainer' }, remarks: { from: null, to: 'Net 7' } },
          }),
        }),
      );
    });

    it('refuses to change a rule’s amount, method or dates', async () => {
      activeRule.mockResolvedValue(rule());
      await expect(service.saveRule(actor, 'p1', { ...dto, amount: 6000 })).rejects.toBeInstanceOf(ConflictException);
      await expect(service.saveRule(actor, 'p1', { ...dto, startDate: '2027-01-01' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(updateRule).not.toHaveBeenCalled();
      expect(insertRule).not.toHaveBeenCalled();
    });

    it('logs nothing when a save changes nothing', async () => {
      activeRule.mockResolvedValue(rule());
      await service.saveRule(actor, 'p1', dto);
      expect(updateRule).toHaveBeenCalled();
      expect(insertRuleLog).not.toHaveBeenCalled();
    });

    it('logs a removal with the rule’s terms', async () => {
      activeRule.mockResolvedValue(rule());
      await service.archiveRule(actor, 'p1');
      expect(insertRuleLog).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ action: 'removed', ruleId: 'r1', details: { terms: expect.objectContaining({ amount: '5000.00' }) } }),
      );
    });

    it('hides pipelines the person can’t open', async () => {
      isPipelineMember.mockResolvedValue(false);
      await expect(service.saveRule(staff, 'p1', dto)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('void', () => {
    it('voids a payment once', async () => {
      findPayment.mockResolvedValue({ id: 'pay1', voidedAt: null, dealPipelineId: 'p1', dealOwnerId: 'u2' });
      voidPayment.mockResolvedValue(true);
      await service.void(actor, 'pay1', 'typo');
      expect(voidPayment).toHaveBeenCalledWith(tx, 'pay1', 'u1', 'typo');
      findPayment.mockResolvedValue({ id: 'pay1', voidedAt: '2026-12-28T00:00:00Z', dealPipelineId: 'p1', dealOwnerId: 'u2' });
      await expect(service.void(actor, 'pay1', 'again')).rejects.toBeInstanceOf(ConflictException);
    });

    it('hides payments on other people’s deals, or on deleted deals, from staff', async () => {
      findPayment.mockResolvedValue({ id: 'pay1', voidedAt: null, dealPipelineId: 'p1', dealOwnerId: 'u9' });
      await expect(service.void(staff, 'pay1', 'x')).rejects.toBeInstanceOf(NotFoundException);
      findPayment.mockResolvedValue({ id: 'pay1', voidedAt: null, dealPipelineId: null, dealOwnerId: null });
      await expect(service.void(staff, 'pay1', 'x')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
