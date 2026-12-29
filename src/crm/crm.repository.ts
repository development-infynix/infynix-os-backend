import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { TenantTx } from '../db/tenant-db.js';
import { roleHasKey } from '../access/permissions.js';
import { DEFAULT_REPORTS_TIMEZONE } from '../reports/reports.repository.js';
import { eligibleOwners } from './crm-assignment.repository.js';
import {
  clients,
  companies,
  crmDealLogs,
  crmDeals,
  crmPipelineStages,
  crmPipelineUsers,
  crmPipelines,
  users,
  type CrmAssignmentRule,
  type CrmDealLogAction,
  type CrmDealStatus,
  type CrmDealStatusChoice,
  type CrmPipelineKind,
} from '../db/schema.js';

export interface CrmPipeline {
  id: string;
  tenantId: string;
  name: string;
  /** Who the deals are for: clients (deals) or companies (opportunities). Part 7. */
  kind: CrmPipelineKind;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmStage {
  id: string;
  tenantId: string;
  pipelineId: string;
  name: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmDeal {
  id: string;
  tenantId: string;
  pipelineId: string;
  stageId: string;
  kind: CrmPipelineKind;
  /** Set on client deals. */
  clientId: string | null;
  /** Set on company deals (opportunities). */
  companyId: string | null;
  position: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  ownerId: string | null;
}

/**
 * Whose deals a query may see: null for the company Owner (every deal), or a
 * manager's or staff member's own id (only deals they own).
 */
export type DealScope = string | null;

/** Drizzle filter for a deal scope; undefined (no filter) for the Owner. */
const ownedBy = (scope: DealScope) => (scope === null ? undefined : eq(crmDeals.ownerId, scope));

/** Raw-SQL filter for a deal scope, for `alias.owner_id`. */
export const ownedBySql = (alias: string, scope: DealScope): SQL =>
  scope === null ? sql`` : sql`and ${sql.raw(alias)}.owner_id = ${scope}`;

/** Someone who can be given pipeline access: active, not the owner, with the `crm` grant. */
export interface CrmEligibleUser {
  id: string;
  fullName: string;
  email: string;
}

/** What the pipeline picker needs: each pipeline with its stages in board order. */
export interface CrmPipelineSummary {
  id: string;
  name: string;
  kind: CrmPipelineKind;
  position: number;
  stages: { id: string; name: string; position: number }[];
  /** Statuses (and `reopen`) a deal's assignee may choose by hand; a missing key is on (crm-statuses.md §4). */
  statusPermissions: Partial<Record<CrmDealStatusChoice, boolean>>;
  /** Stale after this many days without activity; null = off (Q17). */
  staleDays: number | null;
}

/** What the deal drawer shows beyond the card: remarks and where it was copied from. */
export interface CrmDealExtras {
  remarks: string | null;
  /** Set when the deal was made by Add to another pipeline and the original still exists. */
  copiedFrom: { dealId: string; pipelineId: string; pipelineName: string } | null;
}

/** Where an added deal came from, shown in its history. */
export type CrmDealOrigin = 'form' | 'clients' | 'companies' | 'import';

/** One line of a deal's history (docs/pipeline-module.md Part 5). */
export interface CrmDealLog {
  id: string;
  /** `payment_overdue` is never stored: dealHistory works it out from the rules (see there). */
  action: CrmDealLogAction | 'payment_overdue';
  actorId: string | null;
  actorName: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

/**
 * A deal plus the fields a kanban card shows. `name`, `email`, `phone` and
 * `customDetails` are the subject's: the client's, or for an opportunity the
 * company's (Part 7).
 */
export interface CrmDealCard {
  id: string;
  pipelineId: string;
  stageId: string;
  kind: CrmPipelineKind;
  clientId: string | null;
  companyId: string | null;
  position: number;
  name: string;
  email: string | null;
  phone: string | null;
  /** The company's website; null for client deals. */
  website: string | null;
  /** The company's contact person (the phone is theirs); null for client deals. */
  contactName: string | null;
  customDetails: Record<string, unknown>;
  addedAt: Date;
  /** The deal's owner, or null when unassigned. */
  ownerId: string | null;
  ownerName: string | null;
  /** How the owner was assigned (rule, tool or a manual pick); null when unassigned. */
  assignmentSource: CrmAssignmentRule | null;
  /** The deal's active follow-up (at most one), for the card's highlight; null when none. */
  followup: CrmDealCardFollowup | null;
  /** Under the pipeline's payment rule (docs/payments-module.md §4); null with no rule. */
  paymentStatus: CrmPaymentStatus | null;
  /**
   * The stored status (crm-statuses.md). While `followup` is
   * set, the card shows the follow-up's state instead, and the status can't
   * be changed by hand.
   */
  status: CrmDealStatus;
  /** Why it was lost, disqualified or reopened. */
  statusReason: string | null;
  /** No activity for the pipeline's Stale days (never for closed deals); worked out when read. */
  stale: boolean;
}

export type CrmPaymentStatus = 'paid' | 'pending' | 'due';

/** A card's active follow-up: its status (failed once its time has passed) and when it's due. */
export interface CrmDealCardFollowup {
  status: 'follow_up' | 'failed' | 'request_cancelation' | 'completed';
  dueAt: string;
}

/**
 * SQL: when the deal's active follow-up is due, or null. Columns sort on it
 * first (ascending, nulls last): deals with a follow-up lead their stage,
 * soonest due first; the rest keep their board order.
 */
const activeFollowupDue = (dealId: SQL) => sql`(
  select f.ends_at from calendar_events f
   where f.deal_id = ${dealId} and f.type = 'followup' and f.deleted_at is null
     and f.status in ('follow_up', 'failed', 'request_cancelation', 'completed')
   limit 1)`;

/** SQL: the active follow-up of the deal `dealId`, as JSON, or null (one per deal, so no ordering). */
const activeFollowupJson = (dealId: SQL) => sql`(
  select json_build_object(
           'status', case when f.status = 'follow_up' and f.ends_at <= now() then 'failed' else f.status end,
           'dueAt', to_json(f.ends_at) #>> '{}')
    from calendar_events f
   where f.deal_id = ${dealId} and f.type = 'followup' and f.deleted_at is null
     and f.status in ('follow_up', 'failed', 'request_cancelation', 'completed')
   limit 1)`;

/**
 * SQL: the deal's payment status under its pipeline's active rule, worked out
 * now in the company timezone (docs/payments-module.md §4): 'due' when its first
 * unpaid cycle's date has come, 'pending' when it comes within 7 days, 'paid'
 * when every cycle is paid (or paid so far, nothing near), null with no rule
 * or nothing expected yet. Never stored, so it can't go stale.
 */
export const paymentStatusSql = (dealAlias: string) => {
  const d = sql.raw(dealAlias);
  return sql`(
  select case
           when u.n is null then 'paid'
           when a.anchor + (u.n - 1) * r.cycle_days <= t.today then 'due'
           when a.anchor + (u.n - 1) * r.cycle_days <= t.today + ${sql.raw(String(PAYMENT_PENDING_DAYS))} then 'pending'
           when u.n > 1 then 'paid'
         end
    from payment_rules r
    cross join lateral (
      select z.zone, (now() at time zone z.zone)::date as today
        from (select coalesce((select s.timezone from report_settings s limit 1), ${DEFAULT_REPORTS_TIMEZONE}) as zone) z
    ) t
    cross join lateral (
      select case when r.anchor = 'pipeline' then r.start_date
                  else greatest(r.start_date, (${d}.pipeline_joined_at at time zone t.zone)::date) end as anchor
    ) a
    left join lateral (
      select g.n from generate_series(1, r.cycle_count) g(n)
       where not exists (select 1 from payments p
                          where p.rule_id = r.id and p.deal_id = ${d}.id and p.cycle_no = g.n and p.voided_at is null)
       order by g.n limit 1
    ) u on true
   where r.pipeline_id = ${d}.pipeline_id and r.status = 'active')`;
};

/**
 * SQL: whether the deal (alias `dealAlias`) is Stale: its pipeline has Stale
 * days, it isn't closed, and its last history entry (or its creation) is older
 * than that. Worked out when read (crm-statuses.md §1).
 */
export const staleSql = (dealAlias: string) => {
  const d = sql.raw(dealAlias);
  return sql`coalesce((
  select ${d}.status not in ('won', 'lost', 'disqualified')
         and coalesce((select max(l.created_at) from crm_deal_logs l where l.deal_id = ${d}.id), ${d}.created_at)
             < now() - make_interval(days => sp.stale_days)
    from crm_pipelines sp
   where sp.id = ${d}.pipeline_id and sp.stale_days is not null), false)`;
};

/** How many days ahead a cycle counts as Pending (docs/payments-module.md §4). */
export const PAYMENT_PENDING_DAYS = 7;

const pipelineColumns = {
  id: crmPipelines.id,
  tenantId: crmPipelines.tenantId,
  name: crmPipelines.name,
  kind: crmPipelines.kind,
  position: crmPipelines.position,
  createdAt: crmPipelines.createdAt,
  updatedAt: crmPipelines.updatedAt,
};

const stageColumns = {
  id: crmPipelineStages.id,
  tenantId: crmPipelineStages.tenantId,
  pipelineId: crmPipelineStages.pipelineId,
  name: crmPipelineStages.name,
  position: crmPipelineStages.position,
  createdAt: crmPipelineStages.createdAt,
  updatedAt: crmPipelineStages.updatedAt,
};

const dealColumns = {
  id: crmDeals.id,
  tenantId: crmDeals.tenantId,
  pipelineId: crmDeals.pipelineId,
  stageId: crmDeals.stageId,
  kind: crmDeals.kind,
  clientId: crmDeals.clientId,
  companyId: crmDeals.companyId,
  position: crmDeals.position,
  createdBy: crmDeals.createdBy,
  createdAt: crmDeals.createdAt,
  updatedAt: crmDeals.updatedAt,
  ownerId: crmDeals.ownerId,
};

const dealCardColumns = {
  id: crmDeals.id,
  pipelineId: crmDeals.pipelineId,
  stageId: crmDeals.stageId,
  kind: crmDeals.kind,
  clientId: crmDeals.clientId,
  companyId: crmDeals.companyId,
  position: crmDeals.position,
  // The subject: a deal has exactly one of the two (left-joined), so coalesce picks it.
  name: sql<string>`coalesce(${clients.name}, ${companies.name})`,
  email: sql<string | null>`coalesce(${clients.email}, ${companies.email})`,
  phone: sql<string | null>`coalesce(${clients.phone}, ${companies.phone})`,
  website: companies.website,
  contactName: companies.contactName,
  customDetails: sql<Record<string, unknown>>`coalesce(${clients.customDetails}, ${companies.customDetails})`,
  addedAt: crmDeals.createdAt,
  ownerId: crmDeals.ownerId,
  ownerName: users.fullName,
  assignmentSource: crmDeals.assignmentSource,
  followup: sql<CrmDealCardFollowup | null>`${activeFollowupJson(sql`${crmDeals.id}`)}`,
  paymentStatus: sql<CrmPaymentStatus | null>`${paymentStatusSql('crm_deals')}`,
  status: crmDeals.status,
  statusReason: crmDeals.statusReason,
  stale: sql<boolean>`${staleSql('crm_deals')}`,
};

/** No query filters by tenant: RLS in TenantDb does that. */
@Injectable()
export class CrmRepository {
  /* ── Pipelines ────────────────────────────────────────────────────────── */

  /** The pipelines this person may see: all of them for `null` (owners), else their memberships. */
  /**
   * The pipelines this person can see (all of them when `userId` is null, i.e.
   * the owner), each with its stages nested, in one round trip.
   */
  async pipelineSummaries(
    tx: TenantTx,
    userId: string | null,
  ): Promise<CrmPipelineSummary[]> {
    const visible =
      userId === null
        ? sql`true`
        : sql`exists (
            select 1 from ${crmPipelineUsers} u
            where u.pipeline_id = p.id and u.user_id = ${userId}
          )`;
    const result = await tx.execute<CrmPipelineSummary>(sql`
      select p.id, p.name, p.kind, p.position,
             p.status_permissions as "statusPermissions", p.stale_days as "staleDays",
             coalesce(
               (select json_agg(
                         json_build_object('id', s.id, 'name', s.name, 'position', s.position)
                         order by s.position, s.id)
                  from ${crmPipelineStages} s
                 where s.pipeline_id = p.id),
               '[]'::json
             ) as stages
      from ${crmPipelines} p
      where ${visible}
      order by p.position asc, p.id asc
    `);
    return result.rows;
  }

  async isPipelineMember(
    tx: TenantTx,
    pipelineId: string,
    userId: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ userId: crmPipelineUsers.userId })
      .from(crmPipelineUsers)
      .where(
        and(
          eq(crmPipelineUsers.pipelineId, pipelineId),
          eq(crmPipelineUsers.userId, userId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** Active, non-owner people whose role has the `crm` menu, by name. */
  listCrmEligibleUsers(tx: TenantTx): Promise<CrmEligibleUser[]> {
    return tx
      .select({ id: users.id, fullName: users.fullName, email: users.email })
      .from(users)
      .where(and(eq(users.isActive, true), ne(users.role, 'owner'), roleHasKey(sql`${users}`, 'crm')))
      .orderBy(asc(users.fullName), asc(users.id));
  }

  async addPipelineUsers(
    tx: TenantTx,
    rows: { tenantId: string; pipelineId: string; userId: string; grantedBy: string | null }[],
  ): Promise<void> {
    if (!rows.length) return;
    await tx.insert(crmPipelineUsers).values(rows).onConflictDoNothing();
  }

  countPipelines(tx: TenantTx): Promise<number> {
    return tx
      .select({ total: count() })
      .from(crmPipelines)
      .then(([{ total }]) => total);
  }

  async findPipeline(tx: TenantTx, id: string): Promise<CrmPipeline | null> {
    const [row] = await tx
      .select(pipelineColumns)
      .from(crmPipelines)
      .where(eq(crmPipelines.id, id));
    return row ?? null;
  }

  /** Each pipeline's kind, in one query. */
  async pipelineKinds(tx: TenantTx, ids: string[]): Promise<Map<string, CrmPipelineKind>> {
    const rows = await tx
      .select({ id: crmPipelines.id, kind: crmPipelines.kind })
      .from(crmPipelines)
      .where(inArray(crmPipelines.id, ids));
    return new Map(rows.map((row) => [row.id, row.kind]));
  }

  async nextPipelinePosition(tx: TenantTx): Promise<number> {
    const [{ next }] = await tx
      .select({
        next: sql<number>`coalesce(max(${crmPipelines.position}) + 1, 0)::int`,
      })
      .from(crmPipelines);
    return next;
  }

  createPipeline(
    tx: TenantTx,
    data: {
      tenantId: string;
      name: string;
      kind?: CrmPipelineKind;
      position: number;
      createdBy?: string | null;
    },
  ): Promise<CrmPipeline> {
    return tx
      .insert(crmPipelines)
      .values(data)
      .returning(pipelineColumns)
      .then(([row]) => row);
  }

  /**
   * Inserts a pipeline unless the company already has one with that name.
   * Returns null when another request won the race, so only one caller seeds
   * the default stages.
   */
  async createPipelineIfAbsent(
    tx: TenantTx,
    data: { tenantId: string; name: string; position: number },
  ): Promise<CrmPipeline | null> {
    const [row] = await tx
      .insert(crmPipelines)
      .values(data)
      .onConflictDoNothing()
      .returning(pipelineColumns);
    return row ?? null;
  }

  async updatePipeline(
    tx: TenantTx,
    id: string,
    patch: { name?: string; kind?: CrmPipelineKind; position?: number },
  ): Promise<CrmPipeline | null> {
    const [row] = await tx
      .update(crmPipelines)
      .set(patch)
      .where(eq(crmPipelines.id, id))
      .returning(pipelineColumns);
    return row ?? null;
  }

  removePipeline(tx: TenantTx, id: string): Promise<void> {
    return tx.delete(crmPipelines).where(eq(crmPipelines.id, id)).then(() => undefined);
  }

  /* ── Stages ───────────────────────────────────────────────────────────── */

  async findStage(tx: TenantTx, id: string): Promise<CrmStage | null> {
    const [row] = await tx
      .select(stageColumns)
      .from(crmPipelineStages)
      .where(eq(crmPipelineStages.id, id));
    return row ?? null;
  }

  async findPipelineStages(tx: TenantTx, pipelineId: string): Promise<CrmStage[]> {
    return tx
      .select(stageColumns)
      .from(crmPipelineStages)
      .where(eq(crmPipelineStages.pipelineId, pipelineId))
      .orderBy(
        asc(crmPipelineStages.position),
        asc(crmPipelineStages.id),
      );
  }

  async nextStagePosition(tx: TenantTx, pipelineId: string): Promise<number> {
    const [{ next }] = await tx
      .select({
        next: sql<number>`coalesce(max(${crmPipelineStages.position}) + 1, 0)::int`,
      })
      .from(crmPipelineStages)
      .where(eq(crmPipelineStages.pipelineId, pipelineId));
    return next;
  }

  createStage(
    tx: TenantTx,
    data: {
      tenantId: string;
      pipelineId: string;
      name: string;
      position: number;
    },
  ): Promise<CrmStage> {
    return tx
      .insert(crmPipelineStages)
      .values(data)
      .returning(stageColumns)
      .then(([row]) => row);
  }

  createStages(
    tx: TenantTx,
    data: Array<{
      tenantId: string;
      pipelineId: string;
      name: string;
      position: number;
    }>,
  ): Promise<CrmStage[]> {
    if (!data.length) return Promise.resolve([]);
    return tx
      .insert(crmPipelineStages)
      .values(data)
      .returning(stageColumns);
  }

  async updateStage(
    tx: TenantTx,
    id: string,
    patch: { name?: string; position?: number },
  ): Promise<CrmStage | null> {
    const [row] = await tx
      .update(crmPipelineStages)
      .set(patch)
      .where(eq(crmPipelineStages.id, id))
      .returning(stageColumns);
    return row ?? null;
  }

  removeStage(tx: TenantTx, id: string): Promise<void> {
    return tx
      .delete(crmPipelineStages)
      .where(eq(crmPipelineStages.id, id))
      .then(() => undefined);
  }

  /** Deals in a stage; with a scope, only that person's. Unscoped for the delete-stage check. */
  countDealsInStage(tx: TenantTx, stageId: string, scope: DealScope = null): Promise<number> {
    return tx
      .select({ total: count() })
      .from(crmDeals)
      .where(and(eq(crmDeals.stageId, stageId), ownedBy(scope)))
      .then(([{ total }]) => total);
  }

  countStagesInPipeline(tx: TenantTx, pipelineId: string): Promise<number> {
    return tx
      .select({ total: count() })
      .from(crmPipelineStages)
      .where(eq(crmPipelineStages.pipelineId, pipelineId))
      .then(([{ total }]) => total);
  }

  /* ── Deals ────────────────────────────────────────────────────────────── */

  /**
   * F4 (docs/pipeline-module.md Part 6): the deal's follow-ups whose time has passed
   * are saved as failed before its history is read, so the automatic entries
   * are there. Their version stays (nobody changed them).
   */
  async failOverdueFollowups(tx: TenantTx, dealId: string): Promise<void> {
    await tx.execute(sql`
      with failed_now as (
        update calendar_events
           set status = 'failed', updated_at = now()
         where deal_id = ${dealId}::uuid and type = 'followup' and status = 'follow_up'
           and deleted_at is null and ends_at <= now()
        returning id, tenant_id
      )
      insert into calendar_event_log (tenant_id, event_id, actor_id, action, from_status, to_status, meta)
      select tenant_id, id, null, 'failed', 'follow_up', 'failed', '{"automatic": true}'::jsonb from failed_now`);
  }

  async findDeal(tx: TenantTx, id: string): Promise<CrmDeal | null> {
    const [row] = await tx
      .select(dealColumns)
      .from(crmDeals)
      .where(eq(crmDeals.id, id));
    return row ?? null;
  }

  /** The deal of this client (or, for `kind` company, this company) in a pipeline: at most one. */
  async findDealBySubject(
    tx: TenantTx,
    pipelineId: string,
    kind: CrmPipelineKind,
    subjectId: string,
  ): Promise<CrmDeal | null> {
    const subject = kind === 'company' ? crmDeals.companyId : crmDeals.clientId;
    const [row] = await tx
      .select(dealColumns)
      .from(crmDeals)
      .where(
        and(
          eq(crmDeals.pipelineId, pipelineId),
          eq(crmDeals.kind, kind),
          eq(subject, subjectId),
        ),
      );
    return row ?? null;
  }

  /** A stage's deals (every owner) in board order, for re-indexing after a move. */
  dealIdsInStage(tx: TenantTx, stageId: string): Promise<{ id: string; ownerId: string | null }[]> {
    return tx
      .select({ id: crmDeals.id, ownerId: crmDeals.ownerId })
      .from(crmDeals)
      .where(eq(crmDeals.stageId, stageId))
      .orderBy(
        asc(crmDeals.position),
        desc(crmDeals.createdAt),
        desc(crmDeals.id),
      );
  }

  /**
   * Bulk add from the Clients (or Companies) page, in one statement: picks the
   * stage (the given one, or the pipeline's first), keeps the requested clients
   * (or companies, for `kind` company) that exist (RLS hides other companies'),
   * skips those already in the pipeline, and inserts the rest at the end of the
   * stage in request order. One that gets a deal between the check and the
   * insert is skipped by ON CONFLICT. The caller checks the pipeline's kind;
   * the database refuses a mismatch anyway. `stageFound` is false when the
   * stage isn't in this pipeline: nothing is added.
   */
  async addExistingSubjects(
    tx: TenantTx,
    data: {
      tenantId: string;
      pipelineId: string;
      stageId?: string;
      /** Clients for a Clients pipeline, companies for a Companies pipeline. */
      kind: CrmPipelineKind;
      subjectIds: string[];
      createdBy: string;
      /** Where the deals come from, for their history: the add form, the Clients page, or an import. */
      origin: CrmDealOrigin;
      /**
       * Put the new deals at the top of the stage (the add form) instead of
       * the end (bulk adds): the stage's deals shift down in the same statement.
       */
      atTop?: boolean;
    },
  ): Promise<{ stageFound: boolean; found: number; existing: number; added: number }> {
    if (!data.subjectIds.length) return { stageFound: true, found: 0, existing: 0, added: 0 };
    const list = sql.join(
      data.subjectIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const subjectTable = data.kind === 'company' ? companies : clients;
    const subjectColumn = sql.raw(data.kind === 'company' ? 'company_id' : 'client_id');
    const chosenStage = data.stageId ? sql`and s.id = ${data.stageId}` : sql``;
    const result = await tx.execute<{
      stage_found: number;
      found: number;
      existing: number;
      added: number;
    }>(sql`
      with st as (
        select s.id from ${crmPipelineStages} s
         where s.pipeline_id = ${data.pipelineId} ${chosenStage}
         order by s.position asc, s.id asc
         limit 1
      ),
      req as (
        select r.id, r.ord from unnest(array[${list}]::uuid[]) with ordinality as r(id, ord)
      ),
      found as (
        select req.id, req.ord from req join ${subjectTable} c on c.id = req.id
      ),
      existing as (
        select d.${subjectColumn} as subject_id from ${crmDeals} d
         where d.pipeline_id = ${data.pipelineId} and d.kind = ${data.kind}
           and d.${subjectColumn} in (select id from found)
      ),
      start as (
        ${
          data.atTop
            ? sql`select 0 as p`
            : sql`select coalesce(max(d.position) + 1, 0) as p from ${crmDeals} d where d.stage_id = (select id from st)`
        }
      ),
      -- The pipeline's rule picks each new deal's owner (docs/pipeline-module.md Part 2).
      -- The row lock queues concurrent adds so round robin never hands out the same turn twice.
      pipe as (
        select assignment_rule as rule, single_user_id as single, round_robin_cursor as cursor
          from ${crmPipelines} where id = ${data.pipelineId}
         for no key update
      ),
      elig as (
        select coalesce(array_agg(e.user_id order by e.user_id), '{}'::uuid[]) as ids
          from (${eligibleOwners(sql`${data.pipelineId}`)}) e
      ),
      todo as (
        select f.id, f.ord, (row_number() over (order by f.ord) - 1)::int as i
          from found f
         where f.id not in (select subject_id from existing)
      ),
      owned as (
        select t.id, t.i,
               case (select rule from pipe)
                 when 'creator' then case when ${data.createdBy}::uuid = any(e.ids) then ${data.createdBy}::uuid end
                 when 'single_user' then case when (select single from pipe) = any(e.ids) then (select single from pipe) end
                 when 'round_robin' then case when cardinality(e.ids) > 0
                   then e.ids[(((select cursor from pipe) + t.i) % cardinality(e.ids)) + 1] end
               end as owner
          from todo t cross join elig e
      ),
      -- The history trigger reads the origin; it runs after this statement's rows are in.
      origin as (
        select set_config('app.deal_origin', ${data.origin}, true) as v
      ),
      ins as (
        insert into ${crmDeals} (tenant_id, pipeline_id, stage_id, kind, ${subjectColumn}, position, created_by, owner_id, assignment_source)
        select ${data.tenantId}, ${data.pipelineId}, st.id, ${data.kind}, o.id,
               (select p from start) + o.i,
               ${data.createdBy},
               o.owner,
               case when o.owner is not null then (select rule from pipe) end
          from owned o cross join st cross join origin
        on conflict do nothing
        returning 1
      ),
      ${
        data.atTop
          ? sql`-- Make room at the top: the stage's deals move down by the number added.
      shifted as (
        update ${crmDeals} d
           set position = d.position + (select count(*) from ins)
         where d.stage_id = (select id from st) and d.pipeline_id = ${data.pipelineId}
           and (select count(*) from ins) > 0
        returning 1
      ),`
          : sql``
      }
      cursor_moved as (
        update ${crmPipelines}
           set round_robin_cursor = ((select cursor from pipe) + (select count(*) from todo)) % cardinality((select ids from elig))
         where id = ${data.pipelineId}
           and (select rule from pipe) = 'round_robin'
           and cardinality((select ids from elig)) > 0
           and exists (select 1 from st)
        returning 1
      )
      select (select count(*) from st)::int as stage_found,
             (select count(*) from found)::int as found,
             (select count(*) from existing)::int as existing,
             (select count(*) from ins)::int as added
    `);
    const row = result.rows[0];
    return { stageFound: row.stage_found > 0, found: row.found, existing: row.existing, added: row.added };
  }

  /**
   * Holds the pipeline's row until the transaction ends, so deal moves in one
   * pipeline run one after another and each sees the order the last one left.
   * `NO KEY UPDATE` still lets other transactions insert deals and stages that
   * reference the pipeline.
   */
  async lockPipeline(tx: TenantTx, id: string): Promise<boolean> {
    const rows = await tx
      .select({ id: crmPipelines.id })
      .from(crmPipelines)
      .where(eq(crmPipelines.id, id))
      .for('no key update');
    return rows.length > 0;
  }

  /**
   * Reorders every stage of a pipeline in one statement. `invalid` is set when
   * the ids aren't a complete, unique set of that pipeline's stages; in that
   * case nothing is written. The returned stages are in the new board order.
   */
  async reorderStages(
    tx: TenantTx,
    pipelineId: string,
    stageIds: string[],
  ): Promise<{ invalid: boolean; id: string; name: string; position: number }[]> {
    const list = sql.join(
      stageIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const result = await tx.execute<{
      invalid: boolean;
      id: string;
      name: string;
      position: number;
    }>(sql`
      with wanted as (
        select id, ord - 1 as position
        from unnest(array[${list}]::uuid[]) with ordinality as u(id, ord)
      ),
      before as (
        select id, name, position from ${crmPipelineStages} where pipeline_id = ${pipelineId}
      ),
      bad as (
        select
          (select count(*) from wanted) <> (select count(*) from before)
          or (select count(distinct id) from wanted) <> (select count(*) from wanted)
          or exists (select 1 from wanted w where not exists (select 1 from before b where b.id = w.id)) as invalid
      ),
      moved as (
        update ${crmPipelineStages} s
           set position = w.position, updated_at = now()
          from wanted w, bad
         where s.pipeline_id = ${pipelineId}
           and s.id = w.id
           and bad.invalid = false
           and s.position <> w.position
        returning s.id, s.position
      )
      select bad.invalid, b.id, b.name, coalesce(m.position, b.position)::int as position
        from before b
        cross join bad
        left join moved m on m.id = b.id
       order by coalesce(m.position, b.position), b.id
    `);
    return result.rows;
  }

  /**
   * Puts `ids` into the stage in that order (positions 0, 1, 2...) in one
   * statement, writing only the rows whose stage or position changes.
   */
  async placeDeals(tx: TenantTx, stageId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const list = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    );
    await tx.execute(sql`
      update ${crmDeals} as d
      set stage_id = ${stageId}, position = v.ord - 1, updated_at = now()
      from unnest(array[${list}]::uuid[]) with ordinality as v(id, ord)
      where d.id = v.id
        and (d.stage_id <> ${stageId} or d.position <> v.ord - 1)
    `);
  }

  removeDeal(tx: TenantTx, id: string): Promise<void> {
    return tx.delete(crmDeals).where(eq(crmDeals.id, id)).then(() => undefined);
  }

  removeDealsForPipeline(tx: TenantTx, pipelineId: string): Promise<void> {
    return tx
      .delete(crmDeals)
      .where(eq(crmDeals.pipelineId, pipelineId))
      .then(() => undefined);
  }

  countDealsInPipeline(tx: TenantTx, pipelineId: string): Promise<number> {
    return tx
      .select({ total: count() })
      .from(crmDeals)
      .where(eq(crmDeals.pipelineId, pipelineId))
      .then(([{ total }]) => total);
  }

  /**
   * The whole board in one round trip: every stage of the pipeline in order,
   * each with its first `limit` cards (board order) and its true total. One
   * query instead of two per stage matters because they can't overlap: they
   * share the transaction's connection, so each one waits for the last.
   */
  async boardColumns(
    tx: TenantTx,
    pipelineId: string,
    limit: number,
    scope: DealScope = null,
  ): Promise<{
    stages: CrmStage[];
    columns: Record<string, CrmDealCard[]>;
    totals: Record<string, number>;
  }> {
    // Timestamps go out as ISO text: raw queries get Postgres's own format back, not Dates.
    const iso = (column: SQL) => sql`(to_json(${column}) #>> '{}')`;
    const result = await tx.execute<{
      stage_id: string;
      stage_tenant_id: string;
      stage_name: string;
      stage_position: number;
      stage_created_at: string;
      stage_updated_at: string;
      total: number;
      id: string | null;
      kind: CrmPipelineKind;
      client_id: string | null;
      company_id: string | null;
      position: number;
      name: string;
      email: string | null;
      phone: string | null;
      website: string | null;
      contact_name: string | null;
      custom_details: Record<string, unknown> | string | null;
      added_at: string;
      owner_id: string | null;
      owner_name: string | null;
      assignment_source: CrmAssignmentRule | null;
      followup: CrmDealCardFollowup | null;
      payment_status: CrmPaymentStatus | null;
      status: CrmDealStatus;
      status_reason: string | null;
      stale: boolean;
    }>(sql`
      select s.id as stage_id, s.tenant_id as stage_tenant_id, s.name as stage_name,
             s.position as stage_position,
             ${iso(sql`s.created_at`)} as stage_created_at,
             ${iso(sql`s.updated_at`)} as stage_updated_at,
             t.total,
             c.id, c.kind, c.client_id, c.company_id, c.position, c.name, c.email, c.phone,
             c.website, c.contact_name, c.custom_details,
             c.owner_id, c.owner_name, c.assignment_source, c.followup, c.payment_status,
             c.status, c.status_reason, c.stale,
             ${iso(sql`c.created_at`)} as added_at
      from ${crmPipelineStages} s
      cross join lateral (
        select count(*)::int as total from ${crmDeals} d where d.stage_id = s.id ${ownedBySql('d', scope)}
      ) t
      left join lateral (
        select d.id, d.kind, d.client_id, d.company_id, d.position, d.created_at,
               coalesce(cl.name, co.name) as name, coalesce(cl.email, co.email) as email,
               coalesce(cl.phone, co.phone) as phone, co.website, co.contact_name,
               coalesce(cl.custom_details, co.custom_details) as custom_details,
               d.owner_id, ow.full_name as owner_name, d.assignment_source,
               ${activeFollowupJson(sql`d.id`)} as followup,
               ${paymentStatusSql('d')} as payment_status,
               d.status, d.status_reason, ${staleSql('d')} as stale
        from ${crmDeals} d
        left join ${clients} cl on cl.id = d.client_id and cl.tenant_id = d.tenant_id
        left join ${companies} co on co.id = d.company_id and co.tenant_id = d.tenant_id
        left join ${users} ow on ow.id = d.owner_id
        where d.stage_id = s.id ${ownedBySql('d', scope)}
        order by ${activeFollowupDue(sql`d.id`)} asc nulls last, d.position asc, d.created_at desc, d.id desc
        limit ${limit}
      ) c on true
      where s.pipeline_id = ${pipelineId}
      order by s.position asc, s.id asc, (c.followup ->> 'dueAt')::timestamptz asc nulls last,
               c.position asc, c.created_at desc, c.id desc
    `);

    const stages: CrmStage[] = [];
    const columns: Record<string, CrmDealCard[]> = {};
    const totals: Record<string, number> = {};
    for (const row of result.rows) {
      if (!(row.stage_id in columns)) {
        stages.push({
          id: row.stage_id,
          tenantId: row.stage_tenant_id,
          pipelineId,
          name: row.stage_name,
          position: row.stage_position,
          createdAt: new Date(row.stage_created_at),
          updatedAt: new Date(row.stage_updated_at),
        });
        columns[row.stage_id] = [];
        totals[row.stage_id] = row.total;
      }
      if (row.id === null) continue; // a stage with no deals still gets one row
      columns[row.stage_id].push({
        id: row.id,
        pipelineId,
        stageId: row.stage_id,
        kind: row.kind,
        clientId: row.client_id,
        companyId: row.company_id,
        position: row.position,
        name: row.name,
        email: row.email,
        phone: row.phone,
        website: row.website,
        contactName: row.contact_name,
        customDetails:
          typeof row.custom_details === 'string'
            ? (JSON.parse(row.custom_details) as Record<string, unknown>)
            : (row.custom_details ?? {}),
        addedAt: new Date(row.added_at),
        ownerId: row.owner_id,
        ownerName: row.owner_name,
        assignmentSource: row.assignment_source,
        followup: row.followup,
        paymentStatus: row.payment_status,
        status: row.status,
        statusReason: row.status_reason,
        stale: row.stale,
      });
    }
    return { stages, columns, totals };
  }

  /** Newest-first page of one stage; `position` breaks ties for drag order. */
  dealCardsForStage(
    tx: TenantTx,
    stageId: string,
    limit: number,
    offset = 0,
    scope: DealScope = null,
  ): Promise<CrmDealCard[]> {
    return tx
      .select(dealCardColumns)
      .from(crmDeals)
      .leftJoin(
        clients,
        and(eq(clients.id, crmDeals.clientId), eq(clients.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(
        companies,
        and(eq(companies.id, crmDeals.companyId), eq(companies.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(users, eq(users.id, crmDeals.ownerId))
      .where(and(eq(crmDeals.stageId, stageId), ownedBy(scope)))
      .orderBy(
        sql`${activeFollowupDue(sql`${crmDeals.id}`)} asc nulls last`,
        asc(crmDeals.position),
        desc(crmDeals.createdAt),
        desc(crmDeals.id),
      )
      .limit(limit)
      .offset(offset);
  }

  /** What the deal drawer shows beyond the card. */
  async dealExtras(tx: TenantTx, id: string): Promise<CrmDealExtras | null> {
    const result = await tx.execute<{
      remarks: string | null;
      source_id: string | null;
      source_pipeline_id: string | null;
      source_pipeline_name: string | null;
    }>(sql`
      select d.remarks, s.id as source_id, s.pipeline_id as source_pipeline_id, p.name as source_pipeline_name
        from ${crmDeals} d
        left join ${crmDeals} s on s.id = d.source_deal_id
        left join ${crmPipelines} p on p.id = s.pipeline_id
       where d.id = ${id}
    `);
    const row = result.rows[0];
    if (!row) return null;
    return {
      remarks: row.remarks,
      copiedFrom:
        row.source_id && row.source_pipeline_id
          ? { dealId: row.source_id, pipelineId: row.source_pipeline_id, pipelineName: row.source_pipeline_name ?? '' }
          : null,
    };
  }

  /**
   * What changing a deal's status needs, in one query: the deal, its
   * pipeline's toggles, whether a follow-up is open, and whether `memberId`
   * is on the pipeline (true for the Owner, `null`).
   */
  async statusContext(
    tx: TenantTx,
    dealId: string,
    memberId: string | null,
  ): Promise<{
    pipelineId: string;
    ownerId: string | null;
    kind: CrmPipelineKind;
    status: CrmDealStatus;
    permissions: Partial<Record<CrmDealStatusChoice, boolean>>;
    hasFollowup: boolean;
    member: boolean;
  } | null> {
    const result = await tx.execute<{
      pipelineId: string;
      ownerId: string | null;
      kind: CrmPipelineKind;
      status: CrmDealStatus;
      permissions: Partial<Record<CrmDealStatusChoice, boolean>>;
      hasFollowup: boolean;
      member: boolean;
    }>(sql`
      select d.pipeline_id as "pipelineId", d.owner_id as "ownerId", d.kind, d.status,
             p.status_permissions as permissions,
             ${activeFollowupDue(sql`d.id`)} is not null as "hasFollowup",
             ${memberId === null ? sql`true` : sql`exists (select 1 from ${crmPipelineUsers} u where u.pipeline_id = d.pipeline_id and u.user_id = ${memberId})`} as member
        from ${crmDeals} d
        join ${crmPipelines} p on p.id = d.pipeline_id
       where d.id = ${dealId}
    `);
    return result.rows[0] ?? null;
  }

  /**
   * Saves a status chosen by hand, stamping who and when (the history
   * trigger logs it). Only while it's still `from` and no follow-up is open:
   * false otherwise (it changed meanwhile).
   */
  async setStatus(
    tx: TenantTx,
    dealId: string,
    from: CrmDealStatus,
    to: CrmDealStatus,
    reason: string | null,
    actorId: string,
  ): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      update ${crmDeals}
         set status = ${to}, status_reason = ${reason}, status_changed_at = now(),
             status_changed_by = ${actorId}, updated_at = now()
       where id = ${dealId} and status = ${from}
         and ${activeFollowupDue(sql`${crmDeals}.id`)} is null
      returning id
    `);
    return result.rows.length > 0;
  }

  /** Saves remarks; the history trigger keeps the text it replaces. False when the deal is gone. */
  async setRemarks(tx: TenantTx, id: string, remarks: string | null): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      update ${crmDeals} set remarks = ${remarks}, updated_at = now()
       where id = ${id}
      returning id
    `);
    return result.rows.length > 0;
  }

  /**
   * A deal's history, newest first, `limit` per page. Keyset paging on
   * (created_at, id): `before` is the last entry of the previous page.
   *
   * Besides the stored log, each payment that went overdue shows as a
   * `payment_overdue` entry at the start of its due date (the tenant's time
   * zone), worked out here rather than stored, so it always agrees with the
   * rule and the payments (a void brings it back, a payment on or before the
   * due date means there is none). Overdue = its due date has come (today
   * included, as the card's Due) with no live payment for that cycle paid on
   * or before it. Rules in use and ended ones count; an ended rule only up to
   * the day it ended. The id is a stable hash of rule and cycle.
   */
  async dealHistory(
    tx: TenantTx,
    dealId: string,
    limit: number,
    before: { createdAt: string; id: string } | null,
    filter?: 'payments' | 'updates',
  ): Promise<CrmDealLog[]> {
    const only =
      filter === 'payments'
        ? sql`and l.action in ('payment_recorded', 'payment_voided')`
        : filter === 'updates'
          ? sql`and l.action = 'remarks_updated'`
          : sql``;
    const overdue =
      filter === 'updates'
        ? sql``
        : sql`
        union all
        select md5(r.id::text || ':' || g.n)::uuid, 'payment_overdue', null::uuid, null::text,
               jsonb_build_object('automatic', true, 'ruleId', r.id, 'title', r.title, 'cycleNo', g.n,
                                  'cycleCount', r.cycle_count, 'amount', r.amount::text,
                                  'dueOn', to_char(x.due, 'YYYY-MM-DD')),
               (x.due::timestamp at time zone tz.zone)
          from crm_deals d
          cross join (select coalesce((select s.timezone from report_settings s limit 1), ${DEFAULT_REPORTS_TIMEZONE}) as zone) tz
          join payment_rules r on r.pipeline_id = d.pipeline_id
          cross join lateral (
            select case when r.anchor = 'pipeline' then r.start_date
                        else greatest(r.start_date, (d.pipeline_joined_at at time zone tz.zone)::date) end as anchor
          ) a
          cross join lateral generate_series(1, r.cycle_count) g(n)
          cross join lateral (select a.anchor + (g.n - 1) * r.cycle_days as due) x
         where d.id = ${dealId}
           and x.due <= (now() at time zone tz.zone)::date
           and (r.archived_at is null or x.due < (r.archived_at at time zone tz.zone)::date)
           and not exists (select 1 from payments p
                            where p.rule_id = r.id and p.deal_id = d.id and p.cycle_no = g.n
                              and p.voided_at is null and p.paid_on <= x.due)`;
    const after = before
      ? sql`where (e.created_at, e.id) < (${before.createdAt}::timestamptz, ${before.id}::uuid)`
      : sql``;
    const result = await tx.execute<CrmDealLog>(sql`
      select e.id, e.action, e.actor_id as "actorId", e.actor_name as "actorName", e.details,
             to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt"
        from (
          select l.id, l.action::text as action, l.actor_id, l.actor_name, l.details, l.created_at
            from ${crmDealLogs} l
           where l.deal_id = ${dealId} ${only}
          ${overdue}
        ) e
       ${after}
       order by e.created_at desc, e.id desc
       limit ${limit}
    `);
    return result.rows;
  }

  /** The card of this client's (or, for `kind` company, this company's) deal in `pipelineId`. */
  async dealCardForSubject(
    tx: TenantTx,
    pipelineId: string,
    kind: CrmPipelineKind,
    subjectId: string,
  ): Promise<CrmDealCard | null> {
    const subject = kind === 'company' ? crmDeals.companyId : crmDeals.clientId;
    const [row] = await tx
      .select(dealCardColumns)
      .from(crmDeals)
      .leftJoin(
        clients,
        and(eq(clients.id, crmDeals.clientId), eq(clients.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(
        companies,
        and(eq(companies.id, crmDeals.companyId), eq(companies.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(users, eq(users.id, crmDeals.ownerId))
      .where(and(eq(crmDeals.pipelineId, pipelineId), eq(crmDeals.kind, kind), eq(subject, subjectId)));
    return row ?? null;
  }

  async dealCard(tx: TenantTx, id: string): Promise<CrmDealCard | null> {
    const [row] = await tx
      .select(dealCardColumns)
      .from(crmDeals)
      .leftJoin(
        clients,
        and(eq(clients.id, crmDeals.clientId), eq(clients.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(
        companies,
        and(eq(companies.id, crmDeals.companyId), eq(companies.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(users, eq(users.id, crmDeals.ownerId))
      .where(eq(crmDeals.id, id));
    return row ?? null;
  }

  /**
   * Deals in one pipeline matching the client's (or company's) name, email or
   * phone, or the company's website. `%` and `_` typed by the user match
   * literally, like the Clients search.
   */
  searchDeals(
    tx: TenantTx,
    pipelineId: string,
    q: string,
    limit: number,
    scope: DealScope = null,
  ): Promise<CrmDealCard[]> {
    const term = q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const contains = `%${term}%`;
    const search: SQL = or(
      ilike(clients.name, contains),
      ilike(clients.email, contains),
      ilike(clients.phone, contains),
      ilike(companies.name, contains),
      ilike(companies.website, contains),
      ilike(companies.contactName, contains),
      ilike(companies.email, contains),
      ilike(companies.phone, contains),
    )!;
    return tx
      .select(dealCardColumns)
      .from(crmDeals)
      .leftJoin(
        clients,
        and(eq(clients.id, crmDeals.clientId), eq(clients.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(
        companies,
        and(eq(companies.id, crmDeals.companyId), eq(companies.tenantId, crmDeals.tenantId)),
      )
      .leftJoin(users, eq(users.id, crmDeals.ownerId))
      .where(and(eq(crmDeals.pipelineId, pipelineId), search, ownedBy(scope)))
      .orderBy(desc(crmDeals.createdAt), desc(crmDeals.id))
      .limit(limit);
  }
}
