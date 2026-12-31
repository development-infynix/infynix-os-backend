import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { roleHasKey } from '../access/permissions.js';
import { type CrmPaymentStatus, paymentStatusSql } from '../crm/crm.repository.js';
import type {
  CrmPipelineKind,
  PaymentMethod,
  PaymentRuleAnchor,
  PaymentRuleLogAction,
  PaymentRuleMethod,
} from '../db/schema.js';
import type { TenantTx } from '../db/tenant-db.js';
import { insertNotices } from '../notifications/notifications.sql.js';
import { DEFAULT_REPORTS_TIMEZONE } from '../reports/reports.repository.js';

/** A pipeline's payment rule (docs/payments-module.md §3). Amounts are decimal strings. */
export interface PaymentRule {
  id: string;
  pipelineId: string;
  title: string;
  amount: string;
  method: PaymentRuleMethod;
  cycleCount: number;
  cycleDays: number;
  anchor: PaymentRuleAnchor;
  startDate: string;
  status: 'active' | 'archived';
  remarks: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  archivedAt: string | null;
  /** Who ended the rule. */
  archivedByName: string | null;
}

/** A rule on the Payments page's Rules tab, with what it has brought in. */
export interface PaymentRuleSummary extends PaymentRule {
  pipelineName: string;
  pipelineKind: CrmPipelineKind;
  paymentCount: number;
  totalReceived: string;
}

/** One ledger row. Voided payments stay, struck through (P7). */
export interface PaymentRow {
  id: string;
  dealId: string | null;
  clientId: string | null;
  companyId: string | null;
  pipelineId: string | null;
  pipelineName: string | null;
  subjectName: string;
  ruleId: string | null;
  cycleNo: number | null;
  cycleCount: number | null;
  title: string;
  amount: string;
  method: PaymentMethod;
  reference: string | null;
  paidOn: string;
  remarks: string | null;
  recordedBy: string | null;
  recordedByName: string | null;
  createdAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

/** What recording or showing a deal's payments starts from, in one query. */
export interface DealPaymentContext {
  dealId: string;
  pipelineId: string;
  ownerId: string | null;
  /** Today in the company timezone. */
  today: string;
  rule: PaymentRule | null;
  /** The rule's first due date for this deal (P2); null with no rule. */
  anchor: string | null;
  /** Cycles of the active rule this deal has paid (not voided). */
  paidCycles: number[];
  status: CrmPaymentStatus | null;
}

export interface LedgerFilters {
  pipelineId?: string;
  method?: PaymentMethod;
  recordedBy?: string;
  from?: string;
  to?: string;
  q?: string;
}

export interface NewPayment {
  dealId: string;
  ruleId: string | null;
  cycleNo: number | null;
  title: string;
  amount: string;
  method: PaymentMethod;
  reference: string | null;
  paidOn: string;
  remarks: string | null;
  recordedBy: string;
}

/** One entry of a pipeline's payment-rule history. */
export interface PaymentRuleLog {
  id: string;
  action: PaymentRuleLogAction;
  ruleId: string | null;
  actorId: string | null;
  actorName: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface RuleTerms {
  title: string;
  amount: string;
  method: PaymentRuleMethod;
  cycleCount: number;
  cycleDays: number;
  anchor: PaymentRuleAnchor;
  startDate: string;
  remarks: string | null;
}

/** The company timezone (shared with Reports and Calendar for now). */
const zoneSql = sql`coalesce((select s.timezone from report_settings s limit 1), ${DEFAULT_REPORTS_TIMEZONE})`;

const iso = (column: SQL) => sql`to_json(${column}) #>> '{}'`;

/** Rule columns as camelCase JSON-friendly fields, for alias `r` and creator `cu`. */
const ruleSelect = sql`
  r.id, r.pipeline_id as "pipelineId", r.title, r.amount::text as amount, r.method,
  r.cycle_count as "cycleCount", r.cycle_days as "cycleDays", r.anchor,
  r.start_date::text as "startDate", r.status, r.remarks, r.created_by as "createdBy",
  cu.full_name as "createdByName", ${iso(sql`r.created_at`)} as "createdAt",
  ${iso(sql`r.archived_at`)} as "archivedAt",
  (select au.full_name from users au where au.id = r.archived_by) as "archivedByName"`;

/** Ledger columns for alias `p`, with rule `pr`, pipeline `pl`, people `ru` and `vu`. */
const paymentSelect = sql`
  p.id, p.deal_id as "dealId", p.client_id as "clientId", p.company_id as "companyId",
  p.pipeline_id as "pipelineId", pl.name as "pipelineName", p.subject_name as "subjectName",
  p.rule_id as "ruleId", p.cycle_no as "cycleNo", pr.cycle_count as "cycleCount",
  p.title, p.amount::text as amount, p.method, p.reference, p.paid_on::text as "paidOn",
  p.remarks, p.recorded_by as "recordedBy", ru.full_name as "recordedByName",
  ${iso(sql`p.created_at`)} as "createdAt", ${iso(sql`p.voided_at`)} as "voidedAt",
  vu.full_name as "voidedByName", p.void_reason as "voidReason"`;

const paymentJoins = sql`
  left join payment_rules pr on pr.id = p.rule_id
  left join crm_pipelines pl on pl.id = p.pipeline_id
  left join users ru on ru.id = p.recorded_by
  left join users vu on vu.id = p.voided_by`;

/**
 * Payments a manager or staff member may see: on deals they own, in pipelines
 * they can open (the deal visibility rule). The Owner (null) sees every payment.
 */
const visibleSql = (memberId: string | null) =>
  memberId === null
    ? sql``
    : sql`and exists (
        select 1 from crm_deals d
          join crm_pipeline_users pu on pu.pipeline_id = d.pipeline_id and pu.user_id = ${memberId}
         where d.id = p.deal_id and d.owner_id = ${memberId})`;

/**
 * Tells the company Owner and the deal's owner about the payment in the CTE
 * `p` (docs/notification-plan.md D12). The link needs the Payments menu.
 */
const paymentNotices = (what: 'recorded' | 'voided', actorId: string) =>
  insertNotices({
    actorId,
    entityType: 'payment',
    rows: sql`
      select w.id as user_id, ${`payments.${what}`} as kind, ${what === 'recorded' ? 'Payment recorded' : 'Payment voided'} as title,
             p.subject_name || ' · ₹' || trim(to_char(p.amount, 'FM99,99,99,99,99,99,990.00')) || ' · ' || p.title
               || coalesce(' · ' || p.void_reason, '') as body,
             case when ${roleHasKey(sql`w`, 'payments')} then '/payments?payment=' || p.id end as link,
             p.tenant_id, p.id as entity_id, ${`payment:`}::text || p.id || ${`:${what}`}::text as dedupe_key
        from p join users w on w.role = 'owner' or w.id = (select d.owner_id from crm_deals d where d.id = p.deal_id)`,
  });

/** An ILIKE pattern matching `text` anywhere, with its wildcards escaped. */
const contains = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** No query filters by tenant: RLS in TenantDb does that. */
@Injectable()
export class PaymentsRepository {
  /* ── Rules ─────────────────────────────────────────────────────────── */

  async activeRule(tx: TenantTx, pipelineId: string): Promise<PaymentRule | null> {
    const { rows } = await tx.execute<PaymentRule & Record<string, unknown>>(sql`
      select ${ruleSelect}
        from payment_rules r left join users cu on cu.id = r.created_by
       where r.pipeline_id = ${pipelineId} and r.status = 'active'`);
    return rows[0] ?? null;
  }

  /** A rule by id, active or ended (for its export). */
  async findRule(tx: TenantTx, ruleId: string): Promise<PaymentRule | null> {
    const { rows } = await tx.execute<PaymentRule & Record<string, unknown>>(sql`
      select ${ruleSelect}
        from payment_rules r left join users cu on cu.id = r.created_by
       where r.id = ${ruleId}`);
    return rows[0] ?? null;
  }

  /** Every payment under a rule, voided too, oldest first, as far as this person can see. */
  async rulePayments(tx: TenantTx, ruleId: string, memberId: string | null): Promise<PaymentRow[]> {
    const { rows } = await tx.execute<PaymentRow & Record<string, unknown>>(sql`
      select ${paymentSelect}
        from payments p ${paymentJoins}
       where p.rule_id = ${ruleId} ${visibleSql(memberId)}
       order by p.paid_on asc, p.created_at asc, p.id asc`);
    return rows;
  }

  /** Whether any payment (voided too) was recorded under the rule: its terms are then fixed. */
  async ruleHasPayments(tx: TenantTx, ruleId: string): Promise<boolean> {
    const { rows } = await tx.execute<{ used: boolean }>(sql`
      select exists (select 1 from payments where rule_id = ${ruleId}) as used`);
    return rows[0]?.used ?? false;
  }

  async insertRule(tx: TenantTx, pipelineId: string, terms: RuleTerms, userId: string): Promise<string> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      insert into payment_rules (tenant_id, pipeline_id, title, amount, method, cycle_count, cycle_days,
                                 anchor, start_date, remarks, created_by)
      values (nullif(current_setting('app.tenant_id', true), '')::uuid, ${pipelineId}, ${terms.title},
              ${terms.amount}, ${terms.method}, ${terms.cycleCount}, ${terms.cycleDays}, ${terms.anchor},
              ${terms.startDate}, ${terms.remarks}, ${userId})
      returning id`);
    return rows[0].id;
  }

  async updateRule(tx: TenantTx, ruleId: string, terms: RuleTerms): Promise<void> {
    await tx.execute(sql`
      update payment_rules
         set title = ${terms.title}, amount = ${terms.amount}, method = ${terms.method},
             cycle_count = ${terms.cycleCount}, cycle_days = ${terms.cycleDays}, anchor = ${terms.anchor},
             start_date = ${terms.startDate}, remarks = ${terms.remarks}
       where id = ${ruleId} and status = 'active'`);
  }

  /** Appends to the pipeline's rule history; the actor's name is copied in. */
  async insertRuleLog(
    tx: TenantTx,
    entry: { pipelineId: string; ruleId: string | null; action: PaymentRuleLogAction; details: object; actorId: string },
  ): Promise<void> {
    await tx.execute(sql`
      insert into payment_rule_logs (tenant_id, pipeline_id, rule_id, action, actor_id, actor_name, details)
      values (nullif(current_setting('app.tenant_id', true), '')::uuid, ${entry.pipelineId}, ${entry.ruleId},
              ${entry.action}, ${entry.actorId}, (select u.full_name from users u where u.id = ${entry.actorId}),
              ${JSON.stringify(entry.details)}::jsonb)`);
  }

  /** The pipeline's rule history, newest first, before the cursor. */
  async ruleHistory(
    tx: TenantTx,
    pipelineId: string,
    limit: number,
    before: { createdAt: string; id: string } | null,
    /** Only this rule's entries (the rule details drawer). */
    ruleId?: string,
  ): Promise<PaymentRuleLog[]> {
    const { rows } = await tx.execute<PaymentRuleLog & Record<string, unknown>>(sql`
      select l.id, l.action, l.rule_id as "ruleId", l.actor_id as "actorId", l.actor_name as "actorName", l.details,
             to_char(l.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt"
        from payment_rule_logs l
       where l.pipeline_id = ${pipelineId}
         ${ruleId ? sql`and l.rule_id = ${ruleId}` : sql``}
         ${before ? sql`and (l.created_at, l.id) < (${before.createdAt}::timestamptz, ${before.id}::uuid)` : sql``}
       order by l.created_at desc, l.id desc
       limit ${limit}`);
    return rows;
  }

  async archiveRule(tx: TenantTx, ruleId: string, userId: string): Promise<void> {
    await tx.execute(sql`
      update payment_rules set status = 'archived', archived_at = now(), archived_by = ${userId}
       where id = ${ruleId} and status = 'active'`);
  }

  /** The Rules tab: rules of the pipelines this person can open (all for the Owner, null). */
  async listRules(
    tx: TenantTx,
    filter: 'all' | 'active' | 'archived' | 'recurring' | 'one_time',
    memberId: string | null,
  ): Promise<PaymentRuleSummary[]> {
    const where =
      filter === 'active' || filter === 'archived'
        ? sql`r.status = ${filter}`
        : filter === 'recurring'
          ? sql`r.cycle_count > 1`
          : filter === 'one_time'
            ? sql`r.cycle_count = 1`
            : sql`true`;
    const { rows } = await tx.execute<PaymentRuleSummary & Record<string, unknown>>(sql`
      select ${ruleSelect}, pl.name as "pipelineName", pl.kind as "pipelineKind",
             coalesce(s.n, 0)::int as "paymentCount", coalesce(s.total, 0)::text as "totalReceived"
        from payment_rules r
        join crm_pipelines pl on pl.id = r.pipeline_id
        left join users cu on cu.id = r.created_by
        left join lateral (
          select count(*) as n, sum(p.amount) as total from payments p
           where p.rule_id = r.id and p.voided_at is null ${visibleSql(memberId)}
        ) s on true
       where ${where}
         ${memberId === null ? sql`` : sql`and exists (select 1 from crm_pipeline_users pu where pu.pipeline_id = r.pipeline_id and pu.user_id = ${memberId})`}
       -- Rules in use first (by pipeline), then ended ones, latest ended first.
       order by (r.status = 'archived') asc, pl.position asc, pl.name asc, r.archived_at desc nulls first
       limit 200`);
    return rows;
  }

  /* ── A deal's payments ─────────────────────────────────────────────── */

  /** The deal, today, its pipeline's active rule, the cycles paid and the status: one query. */
  async dealContext(tx: TenantTx, dealId: string): Promise<DealPaymentContext | null> {
    const { rows } = await tx.execute<{
      deal_id: string;
      pipeline_id: string;
      owner_id: string | null;
      today: string;
      anchor: string | null;
      paid_cycles: number[] | null;
      status: CrmPaymentStatus | null;
      rule: PaymentRule | null;
    }>(sql`
      select d.id as deal_id, d.pipeline_id, d.owner_id, t.today::text as today,
             case when r.id is null then null
                  when r.anchor = 'pipeline' then r.start_date
                  else greatest(r.start_date, (d.pipeline_joined_at at time zone t.zone)::date) end::text as anchor,
             (select array_agg(p.cycle_no order by p.cycle_no) from payments p
               where p.rule_id = r.id and p.deal_id = d.id and p.voided_at is null) as paid_cycles,
             ${paymentStatusSql('d')} as status,
             (select row_to_json(x) from (select ${ruleSelect}
                 from payment_rules r left join users cu on cu.id = r.created_by
                where r.id = rr.id) x) as rule
        from crm_deals d
        cross join lateral (select z.zone, (now() at time zone z.zone)::date as today
                              from (select ${zoneSql} as zone) z) t
        left join payment_rules r on r.pipeline_id = d.pipeline_id and r.status = 'active'
        left join lateral (select r.id) rr on true
       where d.id = ${dealId}`);
    const row = rows[0];
    if (!row) return null;
    return {
      dealId: row.deal_id,
      pipelineId: row.pipeline_id,
      ownerId: row.owner_id,
      today: row.today,
      rule: row.rule,
      anchor: row.anchor,
      paidCycles: row.paid_cycles ?? [],
      status: row.status,
    };
  }

  /** Every payment on the deal, newest first (any rule, archived or not, and free-form). */
  async dealPayments(tx: TenantTx, dealId: string): Promise<PaymentRow[]> {
    const { rows } = await tx.execute<PaymentRow & Record<string, unknown>>(sql`
      select ${paymentSelect}
        from payments p ${paymentJoins}
       where p.deal_id = ${dealId}
       order by p.paid_on desc, p.created_at desc
       limit 500`);
    return rows;
  }

  /**
   * Records a payment, copying the deal's subject (and its name) and pipeline
   * so the row outlives them. The deal-history trigger logs it, and the Owner
   * and the deal's owner are told in the same statement.
   */
  async insertPayment(tx: TenantTx, data: NewPayment): Promise<string | null> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      with p as (
      insert into payments (tenant_id, deal_id, client_id, company_id, pipeline_id, subject_name,
                            rule_id, cycle_no, title, amount, method, reference, paid_on, remarks, recorded_by)
      select d.tenant_id, d.id, d.client_id, d.company_id, d.pipeline_id, coalesce(cl.name, co.name, 'Unknown'),
             ${data.ruleId}, ${data.cycleNo}, ${data.title}, ${data.amount}, ${data.method},
             ${data.reference}, ${data.paidOn}, ${data.remarks}, ${data.recordedBy}
        from crm_deals d
        left join clients cl on cl.id = d.client_id
        left join companies co on co.id = d.company_id
       where d.id = ${data.dealId}
      returning *),
      n as (${paymentNotices('recorded', data.recordedBy)})
      select id from p`);
    return rows[0]?.id ?? null;
  }

  /** A payment with its deal's pipeline and owner, for the void checks. */
  async findPayment(
    tx: TenantTx,
    id: string,
  ): Promise<{ id: string; voidedAt: string | null; dealPipelineId: string | null; dealOwnerId: string | null } | null> {
    const { rows } = await tx.execute<{
      id: string;
      voidedAt: string | null;
      dealPipelineId: string | null;
      dealOwnerId: string | null;
    }>(sql`
      select p.id, ${iso(sql`p.voided_at`)} as "voidedAt", d.pipeline_id as "dealPipelineId", d.owner_id as "dealOwnerId"
        from payments p left join crm_deals d on d.id = p.deal_id
       where p.id = ${id}`);
    return rows[0] ?? null;
  }

  /** Voids a payment once and tells the Owner and the deal's owner; false if it was already voided. */
  async voidPayment(tx: TenantTx, id: string, userId: string, reason: string): Promise<boolean> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      with p as (
        update payments set voided_at = now(), voided_by = ${userId}, void_reason = ${reason}
         where id = ${id} and voided_at is null
        returning *
      ),
      n as (${paymentNotices('voided', userId)})
      select id from p`);
    return rows.length > 0;
  }

  /* ── The ledger ────────────────────────────────────────────────────── */

  /**
   * One page of the ledger with the filtered set's count and exact total
   * (voided payments listed, not counted in the total), in one query.
   */
  async list(
    tx: TenantTx,
    filters: LedgerFilters,
    memberId: string | null,
    page: number,
    pageSize: number,
  ): Promise<{ items: PaymentRow[]; total: number; totalAmount: string }> {
    const where: SQL[] = [];
    if (filters.pipelineId) where.push(sql`and p.pipeline_id = ${filters.pipelineId}`);
    if (filters.method) where.push(sql`and p.method = ${filters.method}`);
    if (filters.recordedBy) where.push(sql`and p.recorded_by = ${filters.recordedBy}`);
    if (filters.from) where.push(sql`and p.paid_on >= ${filters.from}`);
    if (filters.to) where.push(sql`and p.paid_on <= ${filters.to}`);
    if (filters.q) {
      const like = contains(filters.q);
      where.push(sql`and (p.subject_name ilike ${like} or p.title ilike ${like} or p.reference ilike ${like})`);
    }
    const { rows } = await tx.execute<{
      total: number;
      total_amount: string;
      item: PaymentRow | null;
    }>(sql`
      with f as (
        select p.* from payments p where true ${sql.join(where, sql` `)} ${visibleSql(memberId)}
      ), t as (
        select count(*)::int as total, coalesce(sum(amount) filter (where voided_at is null), 0)::text as total_amount from f
      )
      select t.total, t.total_amount, row_to_json(pg) as item
        from t
        left join lateral (
          select ${paymentSelect}
            from f p ${paymentJoins}
           order by p.paid_on desc, p.created_at desc, p.id desc
           limit ${pageSize} offset ${(page - 1) * pageSize}
        ) pg on true`);
    return {
      total: rows[0]?.total ?? 0,
      totalAmount: rows[0]?.total_amount ?? '0',
      items: rows.flatMap((row) => (row.item ? [row.item] : [])),
    };
  }

  /** One payment, if this person can see it (the Payments page's drawer). */
  async findRow(tx: TenantTx, id: string, memberId: string | null): Promise<PaymentRow | null> {
    const { rows } = await tx.execute<PaymentRow & Record<string, unknown>>(sql`
      select ${paymentSelect}
        from payments p ${paymentJoins}
       where p.id = ${id} ${visibleSql(memberId)}`);
    return rows[0] ?? null;
  }

  /** People who recorded payments this person can see, for the filter; matched by name, at most 50. */
  async recorders(tx: TenantTx, memberId: string | null, q?: string): Promise<{ id: string; fullName: string }[]> {
    const { rows } = await tx.execute<{ id: string; fullName: string }>(sql`
      select u.id, u.full_name as "fullName" from users u
       where u.id in (select p.recorded_by from payments p where p.recorded_by is not null ${visibleSql(memberId)})
         ${q ? sql`and u.full_name ilike ${contains(q)}` : sql``}
       order by u.full_name
       limit 50`);
    return rows;
  }

  /** Pipelines this person can open, for the filter; matched by name, at most 50. */
  async pipelines(tx: TenantTx, memberId: string | null, q?: string): Promise<{ id: string; name: string }[]> {
    const { rows } = await tx.execute<{ id: string; name: string }>(sql`
      select pl.id, pl.name from crm_pipelines pl
       where true
         ${memberId === null ? sql`` : sql`and exists (select 1 from crm_pipeline_users pu where pu.pipeline_id = pl.id and pu.user_id = ${memberId})`}
         ${q ? sql`and pl.name ilike ${contains(q)}` : sql``}
       order by pl.position asc, pl.name asc
       limit 50`);
    return rows;
  }
}
