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
import type { PaymentRuleAnchor } from '../db/schema.js';
import type {
  ListPaymentsQuery,
  RecordPaymentDto,
  SavePaymentRuleDto,
} from './dto/payments.dto.js';
import {
  type DealPaymentContext,
  type PaymentRule,
  type PaymentRuleLog,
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

/** Cycles per page in the deal's Record payment (a 36-cycle rule is 6 pages). */
export const CYCLE_PAGE_SIZE = 6;

export interface DealPaymentsResponse {
  rule: PaymentRule | null;
  status: DealPaymentContext['status'];
  today: string;
  /** This page of the rule's cycles. */
  cycles: PaymentCycle[];
  cyclePage: number;
  cyclePages: number;
  /** Cycles paid, across all pages. */
  paidCount: number;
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

/**
 * A rule's due dates follow from its type, not a choice (docs/payments-plan.md §5):
 * recurring is the pipeline's cycle from the start date, the same for every deal;
 * one-time is due the later of the start date and the day the deal joins.
 */
export const ruleAnchor = (cycleCount: number): PaymentRuleAnchor => (cycleCount > 1 ? 'pipeline' : 'deal_joined');

/** Cycle n is due anchor + (n - 1) × cycle days (docs/payments-plan.md §5). */
export const cycleDueDate = (anchor: string, cycleDays: number, cycleNo: number) =>
  addDays(anchor, (cycleNo - 1) * cycleDays);

/** Rupee amounts as fixed 2-decimal strings, for `numeric` columns and comparisons. */
const money = (value: number | string) => Number(value).toFixed(2);

const RULE_HISTORY_PAGE = 30;

const CSV_COLUMNS: [string, (row: PaymentRow) => string | number | null][] = [
  ['Payment ID', (r) => r.id],
  ['Paid on', (r) => r.paidOn],
  ['Client / company', (r) => r.subjectName],
  ['Pipeline', (r) => r.pipelineName],
  ['For', (r) => r.title],
  ['Payment no.', (r) => (r.cycleNo !== null && r.cycleCount ? `${r.cycleNo} of ${r.cycleCount}` : r.cycleNo)],
  ['Amount (INR)', (r) => r.amount],
  ['Method', (r) => r.method],
  ['Reference', (r) => r.reference],
  ['Remarks', (r) => r.remarks],
  ['Recorded by', (r) => r.recordedByName],
  ['Recorded at (UTC)', (r) => r.createdAt],
  ['Status', (r) => (r.voidedAt ? 'Voided' : 'Recorded')],
  ['Voided at (UTC)', (r) => r.voidedAt],
  ['Voided by', (r) => r.voidedByName],
  ['Void reason', (r) => r.voidReason],
];

/**
 * One CSV cell: quoted when it needs to be, and a leading = + - @ (or tab/CR)
 * neutralised with a quote so a spreadsheet never runs it as a formula.
 */
export const csvCell = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The rows as CSV, with a BOM so Excel reads the ₹ and names as UTF-8. */
export const paymentsCsv = (rows: PaymentRow[]): string =>
  '\uFEFF' +
  [CSV_COLUMNS.map(([name]) => csvCell(name)).join(','), ...rows.map((row) => CSV_COLUMNS.map(([, get]) => csvCell(get(row))).join(','))].join(
    '\r\n',
  ) +
  '\r\n';

/** A safe download name from the rule's title. */
const csvFilename = (title: string) =>
  `payments-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'rule'}.csv`;

/** The terms a history entry shows (the anchor follows from the cycle count). */
const RULE_FIELDS = ['title', 'amount', 'method', 'cycleCount', 'cycleDays', 'startDate', 'remarks'] as const;
type RuleField = (typeof RULE_FIELDS)[number];
type RuleLike = Pick<RuleTerms, RuleField>;

const normalised = (rule: RuleLike, field: RuleField) =>
  field === 'amount' ? money(rule.amount) : field === 'remarks' ? (rule.remarks ?? null) : rule[field];

export const termsSnapshot = (rule: RuleLike) =>
  Object.fromEntries(RULE_FIELDS.map((field) => [field, normalised(rule, field)]));

/** `{ field: { from, to } }` for each term that differs. */
export const ruleChanges = (before: RuleLike, after: RuleLike) =>
  Object.fromEntries(
    RULE_FIELDS.filter((field) => normalised(before, field) !== normalised(after, field)).map((field) => [
      field,
      { from: normalised(before, field), to: normalised(after, field) },
    ]),
  );

/** A history cursor is `<createdAt ISO>|<id>`; anything else is a bad request. */
function decodeCursor(cursor: string | undefined): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  const [createdAt, id] = cursor.split('|');
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new BadRequestException('Invalid cursor');
  }
  return { createdAt, id };
}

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
      anchor: ruleAnchor(dto.cycleCount),
      startDate: dto.startDate,
      remarks: dto.remarks ?? null,
    };
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        await this.pipelineOrFail(tx, actor, pipelineId);
        const current = await this.payments.activeRule(tx, pipelineId);
        const log = (ruleId: string, action: 'created' | 'edited', details: object) =>
          this.payments.insertRuleLog(tx, { pipelineId, ruleId, action, details, actorId: actor.user.id });
        if (!current) {
          const id = await this.payments.insertRule(tx, pipelineId, terms, actor.user.id);
          await log(id, 'created', { terms: termsSnapshot(terms) });
        } else {
          // A rule's terms are fixed once set: only what it's for and the remarks change.
          // Other terms mean removing the rule and adding a new one.
          if (!sameTerms(current, terms)) {
            throw new ConflictException(
              'A payment rule’s amount, method and dates can’t be changed. End the rule and add a new one.',
            );
          }
          await this.payments.updateRule(tx, current.id, terms);
          const changes = ruleChanges(current, terms);
          // Saving without a change writes nothing.
          if (Object.keys(changes).length) await log(current.id, 'edited', { title: terms.title, changes });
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
      await this.payments.insertRuleLog(tx, {
        pipelineId,
        ruleId: current.id,
        action: 'removed',
        details: { terms: termsSnapshot(current) },
        actorId: actor.user.id,
      });
    });
  }

  /**
   * Every payment under a rule as CSV (Payment actions › History, on an ended
   * rule): one row per payment, voided ones included and marked, with who
   * recorded and voided it. Managers and staff get the rows they may see.
   */
  async rulePaymentsCsv(actor: Actor, ruleId: string): Promise<{ filename: string; csv: string }> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const rule = await this.payments.findRule(tx, ruleId);
      if (!rule) throw new NotFoundException('Payment rule not found');
      await this.pipelineOrFail(tx, actor, rule.pipelineId);
      const rows = await this.payments.rulePayments(tx, ruleId, this.memberId(actor));
      return { filename: csvFilename(rule.title), csv: paymentsCsv(rows) };
    });
  }

  /** A rule's own history (Payments › Rules › a rule › History): set, edited, ended. */
  async ruleHistoryFor(
    actor: Actor,
    ruleId: string,
    cursor: string | undefined,
  ): Promise<{ items: PaymentRuleLog[]; nextCursor: string | null }> {
    const before = decodeCursor(cursor);
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const rule = await this.payments.findRule(tx, ruleId);
      if (!rule) throw new NotFoundException('Payment rule not found');
      await this.pipelineOrFail(tx, actor, rule.pipelineId);
      const rows = await this.payments.ruleHistory(tx, rule.pipelineId, RULE_HISTORY_PAGE + 1, before, ruleId);
      const items = rows.slice(0, RULE_HISTORY_PAGE);
      const last = items[items.length - 1];
      return { items, nextCursor: rows.length > RULE_HISTORY_PAGE && last ? `${last.createdAt}|${last.id}` : null };
    });
  }

  /** Payment actions › History: the pipeline's rule created, edited, replaced and removed. */
  async ruleHistory(
    actor: Actor,
    pipelineId: string,
    cursor: string | undefined,
  ): Promise<{ items: PaymentRuleLog[]; nextCursor: string | null }> {
    const before = decodeCursor(cursor);
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.pipelineOrFail(tx, actor, pipelineId);
      const rows = await this.payments.ruleHistory(tx, pipelineId, RULE_HISTORY_PAGE + 1, before);
      const items = rows.slice(0, RULE_HISTORY_PAGE);
      const last = items[items.length - 1];
      return { items, nextCursor: rows.length > RULE_HISTORY_PAGE && last ? `${last.createdAt}|${last.id}` : null };
    });
  }

  listRules(actor: Actor, status: 'active' | 'archived') {
    return this.tenantDb.run(actor.tenant.id, (tx) =>
      this.payments.listRules(tx, status, this.memberId(actor)),
    );
  }

  /* ── A deal's payments ───────────────────────────────────────────────── */

  /** The deal drawer's Payments tab: rule, schedule, status and ledger. */
  async dealPayments(actor: Actor, dealId: string, cyclePage?: number): Promise<DealPaymentsResponse> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const context = await this.dealOrFail(tx, actor, dealId);
      const payments = await this.payments.dealPayments(tx, dealId);
      return buildDealPayments(context, payments, cyclePage);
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
export function buildDealPayments(
  context: DealPaymentContext,
  payments: PaymentRow[],
  cyclePage?: number,
): DealPaymentsResponse {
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
  const nextCycleNo = cycles.find((cycle) => !cycle.paymentId)?.cycleNo ?? null;
  // Without a page asked for: the one holding the first unpaid cycle, or the last when all are paid.
  const cyclePages = Math.max(1, Math.ceil(cycles.length / CYCLE_PAGE_SIZE));
  const page = Math.min(
    cyclePages,
    Math.max(1, cyclePage ?? (nextCycleNo ? Math.ceil(nextCycleNo / CYCLE_PAGE_SIZE) : cyclePages)),
  );
  return {
    rule,
    status: context.status,
    today: context.today,
    cycles: cycles.slice((page - 1) * CYCLE_PAGE_SIZE, page * CYCLE_PAGE_SIZE),
    cyclePage: page,
    cyclePages,
    paidCount: cycles.filter((cycle) => cycle.paymentId).length,
    nextCycleNo,
    payments,
    totalReceived: sumMoney(live.map((payment) => payment.amount)),
  };
}
