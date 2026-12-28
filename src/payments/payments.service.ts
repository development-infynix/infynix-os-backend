import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CrmRepository } from '../crm/crm.repository.js';
import { isUniqueViolation } from '../db/errors.js';
import { TenantDb, type TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import type {
  ListPaymentsQuery,
  RecordPaymentDto,
  SavePaymentRuleDto,
} from './dto/payments.dto.js';
import {
  type DealPaymentContext,
  type PaymentRule,
  type PaymentRow,
  PaymentsRepository,
  type RuleTerms,
} from './payments.repository.js';

/** One cycle of a deal's schedule: its due date and the payment that filled it. */
export interface PaymentCycle {
  cycleNo: number;
  dueDate: string;
  paymentId: string | null;
}

export interface DealPaymentsResponse {
  rule: PaymentRule | null;
  status: DealPaymentContext['status'];
  today: string;
  cycles: PaymentCycle[];
  /** The first unpaid cycle (recorded by default); null when all are paid or no rule. */
  nextCycleNo: number | null;
  payments: PaymentRow[];
  /** Sum of the deal's payments that aren't voided. */
  totalReceived: string;
}

/** `YYYY-MM-DD` plus whole days, in calendar dates (no timezone involved). */
export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** Cycle n is due anchor + (n - 1) × cycle days (docs/payments-plan.md §5). */
export const cycleDueDate = (anchor: string, cycleDays: number, cycleNo: number) =>
  addDays(anchor, (cycleNo - 1) * cycleDays);

/** Rupee amounts as fixed 2-decimal strings, for `numeric` columns and comparisons. */
const money = (value: number | string) => Number(value).toFixed(2);

const sumMoney = (values: string[]) =>
  (values.reduce((total, value) => total + Math.round(Number(value) * 100), 0) / 100).toFixed(2);

@Injectable()
export class PaymentsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly payments: PaymentsRepository,
    private readonly crm: CrmRepository,
  ) {}

  /* ── Rules (Payment actions) ─────────────────────────────────────────── */

  /** The pipeline's active rule, or null. */
  async pipelineRule(actor: Actor, pipelineId: string): Promise<PaymentRule | null> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.pipelineOrFail(tx, actor, pipelineId);
      return this.payments.activeRule(tx, pipelineId);
    });
  }

  /**
   * Sets the pipeline's rule. Title and remarks can always change; the terms
   * only while no payment uses the rule, after which the change archives it
   * and starts a new one (P1, and history stays true).
   */
  async saveRule(actor: Actor, pipelineId: string, dto: SavePaymentRuleDto): Promise<PaymentRule> {
    const terms: RuleTerms = {
      title: dto.title,
      amount: money(dto.amount),
      method: dto.method,
      cycleCount: dto.cycleCount,
      cycleDays: dto.cycleDays,
      anchor: dto.anchor,
      startDate: dto.startDate,
      remarks: dto.remarks ?? null,
    };
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        await this.pipelineOrFail(tx, actor, pipelineId);
        const current = await this.payments.activeRule(tx, pipelineId);
        if (!current) {
          await this.payments.insertRule(tx, pipelineId, terms, actor.user.id);
        } else if (sameTerms(current, terms) || !(await this.payments.ruleHasPayments(tx, current.id))) {
          await this.payments.updateRule(tx, current.id, terms);
        } else {
          await this.payments.archiveRule(tx, current.id, actor.user.id);
          await this.payments.insertRule(tx, pipelineId, terms, actor.user.id);
        }
        const saved = await this.payments.activeRule(tx, pipelineId);
        if (!saved) throw new NotFoundException('Pipeline not found');
        return saved;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Someone else just changed this pipeline’s payment rule. Reopen it and try again.');
      }
      throw error;
    }
  }

  /** Archives the pipeline's rule; its payments stay in the ledger. */
  async archiveRule(actor: Actor, pipelineId: string): Promise<void> {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.pipelineOrFail(tx, actor, pipelineId);
      const current = await this.payments.activeRule(tx, pipelineId);
      if (!current) throw new NotFoundException('This pipeline has no payment rule');
      await this.payments.archiveRule(tx, current.id, actor.user.id);
    });
  }

  listRules(actor: Actor, status: 'active' | 'archived') {
    return this.tenantDb.run(actor.tenant.id, (tx) =>
      this.payments.listRules(tx, status, this.memberId(actor)),
    );
  }

  /* ── A deal's payments ───────────────────────────────────────────────── */

  /** The deal drawer's Payments tab: rule, schedule, status and ledger. */
  async dealPayments(actor: Actor, dealId: string): Promise<DealPaymentsResponse> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const context = await this.dealOrFail(tx, actor, dealId);
      const payments = await this.payments.dealPayments(tx, dealId);
      return buildDealPayments(context, payments);
    });
  }

  /**
   * Records a payment on the deal. Under the pipeline's rule it fills one
   * cycle (the first unpaid one unless another is chosen; early is fine, P6)
   * with the rule's title, amount and method. With no rule it's free-form (P4).
   */
  async record(actor: Actor, dealId: string, dto: RecordPaymentDto): Promise<{ id: string }> {
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const context = await this.dealOrFail(tx, actor, dealId);
        const paidOn = dto.paidOn ?? context.today;
        if (paidOn > context.today) {
          throw new BadRequestException('The payment date can’t be in the future.');
        }
        const common = {
          dealId,
          reference: dto.reference ?? null,
          paidOn,
          remarks: dto.remarks ?? null,
          recordedBy: actor.user.id,
        };
        const rule = context.rule;
        let id: string | null;
        if (rule) {
          if (dto.title !== undefined || dto.amount !== undefined) {
            throw new BadRequestException({
              errorCode: 'rule_payment_fields',
              message: 'This pipeline has a payment rule: the payment takes its title and amount.',
            });
          }
          const method = rule.method === 'any' ? dto.method : rule.method;
          if (!method) throw new BadRequestException('Pick how it was paid.');
          if (rule.method !== 'any' && dto.method && dto.method !== rule.method) {
            throw new BadRequestException('This pipeline’s rule takes one payment method only.');
          }
          const paid = new Set(context.paidCycles);
          const cycleNo = dto.cycleNo ?? firstUnpaid(rule.cycleCount, paid);
          if (cycleNo === null || paid.has(cycleNo)) throw cyclePaid();
          if (cycleNo > rule.cycleCount) {
            throw new BadRequestException(`This rule has ${rule.cycleCount} cycle${rule.cycleCount === 1 ? '' : 's'}.`);
          }
          id = await this.payments.insertPayment(tx, {
            ...common,
            ruleId: rule.id,
            cycleNo,
            title: rule.title,
            amount: rule.amount,
            method,
          });
        } else {
          if (dto.cycleNo !== undefined) {
            throw new BadRequestException('This pipeline has no payment rule, so there are no cycles.');
          }
          if (!dto.title || dto.amount === undefined || !dto.method) {
            throw new BadRequestException('Enter what it’s for, the amount and how it was paid.');
          }
          id = await this.payments.insertPayment(tx, {
            ...common,
            ruleId: null,
            cycleNo: null,
            title: dto.title,
            amount: money(dto.amount),
            method: dto.method,
          });
        }
        if (!id) throw new NotFoundException('Deal not found');
        return { id };
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw cyclePaid();
      throw error;
    }
  }

  /** Voids a payment with a reason (P7). Only payments on deals this person can see. */
  async void(actor: Actor, id: string, reason: string): Promise<void> {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const payment = await this.payments.findPayment(tx, id);
      const visible =
        payment &&
        (this.memberId(actor) === null ||
          (payment.dealPipelineId !== null &&
            payment.dealOwnerId === actor.user.id &&
            (await this.crm.isPipelineMember(tx, payment.dealPipelineId, actor.user.id))));
      if (!payment || !visible) throw new NotFoundException('Payment not found');
      if (payment.voidedAt) throw new ConflictException('This payment is already voided.');
      if (!(await this.payments.voidPayment(tx, id, actor.user.id, reason))) {
        throw new ConflictException('This payment is already voided.');
      }
    });
  }

  /* ── The ledger ──────────────────────────────────────────────────────── */

  list(actor: Actor, query: ListPaymentsQuery) {
    const { page, pageSize, ...filters } = query;
    return this.tenantDb.run(actor.tenant.id, async (tx) => ({
      ...(await this.payments.list(tx, filters, this.memberId(actor), page, pageSize)),
      page,
      pageSize,
    }));
  }

  async get(actor: Actor, id: string): Promise<PaymentRow> {
    const row = await this.tenantDb.run(actor.tenant.id, (tx) => this.payments.findRow(tx, id, this.memberId(actor)));
    if (!row) throw new NotFoundException('Payment not found');
    return row;
  }

  recorders(actor: Actor, q?: string) {
    return this.tenantDb.run(actor.tenant.id, (tx) => this.payments.recorders(tx, this.memberId(actor), q));
  }

  pipelines(actor: Actor, q?: string) {
    return this.tenantDb.run(actor.tenant.id, (tx) => this.payments.pipelines(tx, this.memberId(actor), q));
  }

  /* ── Access ──────────────────────────────────────────────────────────── */

  /** Null for the Owner (every deal and pipeline), otherwise the person's id. */
  private memberId(actor: Actor): string | null {
    return actor.user.role === 'owner' ? null : actor.user.id;
  }

  /** The pipeline, if this person can open it; otherwise not found (no leak). */
  private async pipelineOrFail(tx: TenantTx, actor: Actor, pipelineId: string): Promise<void> {
    const memberId = this.memberId(actor);
    const pipeline = await this.crm.findPipeline(tx, pipelineId);
    if (!pipeline || (memberId !== null && !(await this.crm.isPipelineMember(tx, pipelineId, memberId)))) {
      throw new NotFoundException('Pipeline not found');
    }
  }

  /** The deal's payment context, if this person can see the deal (own deals, pipeline access). */
  private async dealOrFail(tx: TenantTx, actor: Actor, dealId: string): Promise<DealPaymentContext> {
    const memberId = this.memberId(actor);
    const context = await this.payments.dealContext(tx, dealId);
    const visible =
      context &&
      (memberId === null ||
        (context.ownerId === memberId && (await this.crm.isPipelineMember(tx, context.pipelineId, memberId))));
    if (!context || !visible) throw new NotFoundException('Deal not found');
    return context;
  }
}

const cyclePaid = () =>
  new ConflictException({ errorCode: 'cycle_paid', message: 'That cycle is already paid.' });

const firstUnpaid = (cycleCount: number, paid: Set<number>): number | null => {
  for (let n = 1; n <= cycleCount; n++) if (!paid.has(n)) return n;
  return null;
};

const sameTerms = (rule: PaymentRule, terms: RuleTerms) =>
  money(rule.amount) === terms.amount &&
  rule.method === terms.method &&
  rule.cycleCount === terms.cycleCount &&
  rule.cycleDays === terms.cycleDays &&
  rule.anchor === terms.anchor &&
  rule.startDate === terms.startDate;

/** The Payments tab from the deal's context and ledger. */
export function buildDealPayments(context: DealPaymentContext, payments: PaymentRow[]): DealPaymentsResponse {
  const { rule, anchor } = context;
  const live = payments.filter((payment) => !payment.voidedAt);
  const byCycle = new Map(
    live.filter((payment) => rule && payment.ruleId === rule.id).map((payment) => [payment.cycleNo, payment.id]),
  );
  const cycles: PaymentCycle[] =
    rule && anchor
      ? Array.from({ length: rule.cycleCount }, (_, index) => ({
          cycleNo: index + 1,
          dueDate: cycleDueDate(anchor, rule.cycleDays, index + 1),
          paymentId: byCycle.get(index + 1) ?? null,
        }))
      : [];
  return {
    rule,
    status: context.status,
    today: context.today,
    cycles,
    nextCycleNo: cycles.find((cycle) => !cycle.paymentId)?.cycleNo ?? null,
    payments,
    totalReceived: sumMoney(live.map((payment) => payment.amount)),
  };
}
