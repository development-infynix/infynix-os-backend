import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { roleHasKey } from '../access/permissions.js';
import type { ProposalKind, ProposalLogAction, ProposalStatus } from '../db/schema.js';
import type { TenantTx } from '../db/tenant-db.js';
import type { ProposalBuyer, ProposalDesign, ProposalItem, ProposalPage, SaveProposal } from './document.schema.js';
import type { DocumentTotals, TaxMode } from './pricing.js';

/** Stored statuses plus `expired`: sent, and past its valid-until date (worked out when read). */
export type ShownStatus = ProposalStatus | 'expired';

export interface ProposalSummary {
  id: string;
  kind: ProposalKind;
  code: string;
  title: string;
  status: ShownStatus;
  buyerName: string;
  valueTotal: string;
  valueRecurring: string;
  ownerId: string | null;
  ownerName: string | null;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

/** The seller as printed. Files are keys; the service turns them into signed links. */
export interface BrandRow {
  name: string;
  gstin: string | null;
  address: string | null;
  pinCode: string | null;
  stateCode: string;
  logoKey: string | null;
}

export interface ImageRow {
  id: string;
  kind: 'seal' | 'signature';
  title: string;
  key: string;
  archived: boolean;
}

/** What was sent, frozen: everything needed to print it again. */
export interface Snapshot {
  code: string;
  kind: ProposalKind;
  title: string;
  issuedOn: string;
  validUntil: string | null;
  buyer: ProposalBuyer;
  items: ProposalItem[];
  pages: ProposalPage[];
  design: ProposalDesign;
  notes: string;
  terms: string;
  taxMode: TaxMode;
  totals: DocumentTotals;
  brand: BrandRow;
  seal: { title: string; key: string } | null;
  signature: { title: string; key: string } | null;
}

export interface ProposalLog {
  id: string;
  action: ProposalLogAction;
  actorName: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface ProposalRow {
  id: string;
  kind: ProposalKind;
  code: string;
  title: string;
  storedStatus: ProposalStatus;
  status: ShownStatus;
  clientId: string | null;
  companyId: string | null;
  dealId: string | null;
  dealPipeline: string | null;
  ownerId: string | null;
  ownerName: string | null;
  createdBy: string | null;
  createdByName: string | null;
  buyer: ProposalBuyer;
  items: ProposalItem[];
  pages: ProposalPage[];
  design: ProposalDesign;
  notes: string | null;
  terms: string | null;
  validUntil: string | null;
  sealId: string | null;
  signatureId: string | null;
  revision: number;
  versionNo: number;
  sentAt: string | null;
  decidedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Today in India: the issue date of a document sent now. */
  today: string;
  brand: Omit<BrandRow, 'name'> | null;
  images: ImageRow[];
  snapshot: Snapshot | null;
  logs: ProposalLog[];
}

export interface Customer {
  id: string;
  kind: 'client' | 'company';
  name: string;
  contact: string | null;
  email: string | null;
  phone: string | null;
  gstin: string | null;
  stateCode: string | null;
}

export interface NewProposal {
  kind: ProposalKind;
  prefix: string;
  title: string;
  clientId: string | null;
  companyId: string | null;
  dealId: string | null;
  userId: string;
  action: 'created' | 'duplicated';
  details: Record<string, unknown>;
  body: Omit<SaveProposal, 'revision' | 'title'>;
  totals: DocumentTotals;
}

export interface ListFilters {
  q?: string;
  status?: ShownStatus | 'archived';
  kind?: ProposalKind;
  dealId?: string;
}

/** Quotes and proposals run on Indian time, whatever the server's: dates and the financial year. */
const todaySql = sql`(now() at time zone 'Asia/Kolkata')::date`;
const tenantSql = sql`nullif(current_setting('app.tenant_id', true), '')::uuid`;
const iso = (column: SQL) => sql`to_json(${column}) #>> '{}'`;
const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;
const contains = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const statusSql = sql`case when p.status = 'sent' and p.valid_until < ${todaySql} then 'expired' else p.status end`;

/** Managers and Staff see what they created or are assigned; the Owner (null) sees everything. */
const visible = (memberId: string | null) =>
  memberId === null ? sql`` : sql`and (p.owner_id = ${memberId} or p.created_by = ${memberId})`;

const logValues = (proposalId: SQL, action: ProposalLogAction, userId: string, details: unknown = {}) => sql`
  insert into proposal_logs (tenant_id, proposal_id, action, actor_id, actor_name, details)
  select ${tenantSql}, ${proposalId}, ${action}, ${userId}::uuid, (select full_name from users where id = ${userId}::uuid), ${json(details)}`;

/** No query filters by tenant: RLS in TenantDb does that. */
@Injectable()
export class ProposalsRepository {
  /** One page with the filtered set's count and total value, in one query. */
  async list(tx: TenantTx, f: ListFilters, memberId: string | null, page: number, pageSize: number) {
    const where: SQL[] = [];
    if (f.status === 'archived') where.push(sql`and p.archived_at is not null`);
    // A deal lists everything on it that this person can see, archived too.
    else if (!f.dealId) where.push(sql`and p.archived_at is null`);
    if (f.status && f.status !== 'archived') where.push(sql`and ${statusSql} = ${f.status}`);
    if (f.kind) where.push(sql`and p.kind = ${f.kind}`);
    if (f.dealId) where.push(sql`and p.deal_id = ${f.dealId}`);
    if (f.q) {
      const like = contains(f.q);
      where.push(sql`and (p.code ilike ${like} or p.title ilike ${like} or p.buyer ->> 'name' ilike ${like})`);
    }
    const { rows } = await tx.execute<{ total: number; total_value: string; item: ProposalSummary | null }>(sql`
      with f as (
        select p.* from proposals p where true ${sql.join(where, sql` `)} ${visible(memberId)}
      ), t as (
        select count(*)::int as total, coalesce(sum(value_total), 0)::text as total_value from f
      )
      select t.total, t.total_value, row_to_json(pg) as item
        from t
        left join lateral (
          select p.id, p.kind, p.code, p.title, ${statusSql} as status, p.buyer ->> 'name' as "buyerName",
                 p.value_total::text as "valueTotal", p.value_recurring::text as "valueRecurring",
                 p.owner_id as "ownerId", u.full_name as "ownerName", p.valid_until::text as "validUntil",
                 p.created_at as "createdAt", p.updated_at as "updatedAt", p.archived_at as "archivedAt"
            from f p left join users u on u.id = p.owner_id
           order by p.created_at desc, p.id desc
           limit ${pageSize} offset ${(page - 1) * pageSize}
        ) pg on true`);
    return {
      total: rows[0]?.total ?? 0,
      totalValue: rows[0]?.total_value ?? '0',
      items: rows.flatMap((row) => (row.item ? [row.item] : [])),
    };
  }

  /**
   * A document with everything its page needs: the company's print details,
   * seals and signatures (in use, plus the chosen ones), the last sent version
   * and the history. `lock` holds the row for a change in this transaction.
   */
  async find(tx: TenantTx, id: string, memberId: string | null, lock = false): Promise<ProposalRow | null> {
    const { rows } = await tx.execute<ProposalRow & Record<string, unknown>>(sql`
      select p.id, p.kind, p.code, p.title, p.status as "storedStatus", ${statusSql} as status,
             p.client_id as "clientId", p.company_id as "companyId", p.deal_id as "dealId",
             (select pl.name from crm_deals d join crm_pipelines pl on pl.id = d.pipeline_id where d.id = p.deal_id) as "dealPipeline",
             p.owner_id as "ownerId", (select full_name from users where id = p.owner_id) as "ownerName",
             p.created_by as "createdBy", (select full_name from users where id = p.created_by) as "createdByName",
             p.buyer, p.items, p.pages, p.design, p.notes, p.terms, p.valid_until::text as "validUntil",
             p.seal_id as "sealId", p.signature_id as "signatureId", p.revision, p.version_no as "versionNo",
             ${iso(sql`p.sent_at`)} as "sentAt", ${iso(sql`p.decided_at`)} as "decidedAt",
             ${iso(sql`p.archived_at`)} as "archivedAt", ${iso(sql`p.created_at`)} as "createdAt",
             ${iso(sql`p.updated_at`)} as "updatedAt", ${todaySql}::text as today,
             (select json_build_object('gstin', o.gstin, 'address', o.address, 'pinCode', o.pin_code,
                                       'stateCode', o.state_code, 'logoKey', o.logo_key)
                from organisation_settings o) as brand,
             coalesce((select json_agg(json_build_object('id', i.id, 'kind', i.kind, 'title', i.title, 'key', i.file_key,
                                                         'archived', i.archived_at is not null) order by i.created_at, i.id)
                from organisation_images i
               where i.archived_at is null or i.id in (p.seal_id, p.signature_id)), '[]'::json) as images,
             (select v.snapshot from proposal_versions v
               where v.proposal_id = p.id and v.version_no = p.version_no) as snapshot,
             coalesce((select json_agg(l) from (
                select l.id, l.action, l.actor_name as "actorName", l.details, l.created_at as "createdAt"
                  from proposal_logs l where l.proposal_id = p.id
                 order by l.created_at desc, l.id desc limit 100) l), '[]'::json) as logs
        from proposals p
       where p.id = ${id} ${visible(memberId)}
       ${lock ? sql`for update of p` : sql``}`);
    return rows[0] ?? null;
  }

  async version(tx: TenantTx, id: string, versionNo: number, memberId: string | null): Promise<Snapshot | null> {
    const { rows } = await tx.execute<{ snapshot: Snapshot }>(sql`
      select v.snapshot from proposal_versions v join proposals p on p.id = v.proposal_id
       where v.proposal_id = ${id} and v.version_no = ${versionNo} ${visible(memberId)}`);
    return rows[0]?.snapshot ?? null;
  }

  /**
   * Creates a document with the next number of the financial year (April to
   * March, Indian time) and its first history entry, in one statement. The
   * counter row is locked by the upsert, so two people never get one number.
   */
  async create(tx: TenantTx, d: NewProposal): Promise<string> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      with n as (
        insert into proposal_numbers (tenant_id, year, value)
        values (${tenantSql}, extract(year from (now() at time zone 'Asia/Kolkata') - interval '3 months')::int, 1)
        on conflict (tenant_id, year) do update set value = proposal_numbers.value + 1
        returning year, value
      ), p as (
        insert into proposals (tenant_id, kind, code, title, client_id, company_id, deal_id, owner_id, created_by,
                               buyer, items, pages, design, notes, terms, valid_until, seal_id, signature_id,
                               value_one_off, value_recurring, value_total)
        select ${tenantSql}, ${d.kind},
               ${d.prefix}::text || '-' || n.year || '-' || lpad(n.value::text, greatest(4, length(n.value::text)), '0'),
               ${d.title}, ${d.clientId}::uuid, ${d.companyId}::uuid, ${d.dealId}::uuid, ${d.userId}::uuid, ${d.userId}::uuid,
               ${json(d.body.buyer)}, ${json(d.body.items)}, ${json(d.body.pages)}, ${json(d.body.design)},
               ${d.body.notes || null}, ${d.body.terms || null}, ${d.body.validUntil}::date,
               ${d.body.sealId}::uuid, ${d.body.signatureId}::uuid,
               ${d.totals.oneOff}::numeric, ${d.totals.recurringTotal}::numeric, ${d.totals.total}::numeric
          from n
        returning id
      ), l as (
        insert into proposal_logs (tenant_id, proposal_id, action, actor_id, actor_name, details)
        select ${tenantSql}, p.id, ${d.action}, ${d.userId}::uuid,
               (select full_name from users where id = ${d.userId}::uuid), ${json(d.details)}
          from p
      )
      select id from p`);
    return rows[0].id;
  }

  /**
   * Saves a draft if it's still at the revision the edit was made from, and
   * returns the new revision; null when it moved on. Saves by one person
   * within an hour of their last share one "edited" entry.
   */
  async save(tx: TenantTx, id: string, d: SaveProposal, totals: DocumentTotals, userId: string): Promise<{ revision: number; updatedAt: string } | null> {
    const { rows } = await tx.execute<{ revision: number; updatedAt: string }>(sql`
      with p as (
        update proposals
           set title = ${d.title}, buyer = ${json(d.buyer)}, items = ${json(d.items)}, pages = ${json(d.pages)},
               design = ${json(d.design)}, notes = ${d.notes || null}, terms = ${d.terms || null},
               valid_until = ${d.validUntil}::date, seal_id = ${d.sealId}::uuid, signature_id = ${d.signatureId}::uuid,
               value_one_off = ${totals.oneOff}::numeric, value_recurring = ${totals.recurringTotal}::numeric,
               value_total = ${totals.total}::numeric, revision = revision + 1, updated_at = now()
         where id = ${id} and status = 'draft' and archived_at is null and revision = ${d.revision}
        returning id, revision, updated_at
      ), last as (
        select l.id, l.action, l.actor_id, l.created_at from proposal_logs l
         where l.proposal_id = ${id} order by l.created_at desc, l.id desc limit 1
      ), again as (
        update proposal_logs l set created_at = now() from last, p
         where l.id = last.id and last.action = 'edited' and last.actor_id = ${userId}::uuid
           and last.created_at > now() - interval '1 hour'
        returning l.id
      ), fresh as (
        ${logValues(sql`p.id`, 'edited', userId)} from p
         where not exists (select 1 from last where last.action = 'edited' and last.actor_id = ${userId}::uuid
                              and last.created_at > now() - interval '1 hour')
      )
      select revision, ${iso(sql`updated_at`)} as "updatedAt" from p`);
    return rows[0] ?? null;
  }

  /** Freezes the next version and marks the document sent. The caller holds the row's lock. */
  async send(tx: TenantTx, id: string, versionNo: number, snapshot: Snapshot, userId: string): Promise<void> {
    await tx.execute(sql`
      with v as (
        insert into proposal_versions (tenant_id, proposal_id, version_no, snapshot, created_by)
        values (${tenantSql}, ${id}, ${versionNo}, ${json(snapshot)}, ${userId}::uuid)
      ), p as (
        update proposals
           set status = 'sent', version_no = ${versionNo}, sent_at = now(), decided_at = null,
               value_one_off = ${snapshot.totals.oneOff}::numeric, value_recurring = ${snapshot.totals.recurringTotal}::numeric,
               value_total = ${snapshot.totals.total}::numeric, revision = revision + 1, updated_at = now()
         where id = ${id}
      )
      ${logValues(sql`${id}::uuid`, 'sent', userId, { versionNo, total: snapshot.totals.total })}`);
  }

  /** Accepted, declined, or back to draft. The caller holds the row's lock. */
  async setStatus(tx: TenantTx, id: string, status: Exclude<ProposalStatus, 'sent'>, versionNo: number, userId: string): Promise<void> {
    await tx.execute(sql`
      with p as (
        update proposals
           set status = ${status}, decided_at = ${status === 'draft' ? sql`null` : sql`now()`},
               revision = revision + 1, updated_at = now()
         where id = ${id}
      )
      ${logValues(sql`${id}::uuid`, status === 'draft' ? 'reopened' : status, userId, { versionNo })}`);
  }

  async setArchived(tx: TenantTx, id: string, archived: boolean, userId: string): Promise<void> {
    await tx.execute(sql`
      with p as (
        update proposals set archived_at = ${archived ? sql`now()` : sql`null`}, revision = revision + 1, updated_at = now()
         where id = ${id}
      )
      ${logValues(sql`${id}::uuid`, archived ? 'archived' : 'restored', userId)}`);
  }

  /** Assigns the document to someone who can open it; false when they can't. */
  async assign(tx: TenantTx, id: string, ownerId: string, userId: string): Promise<boolean> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      with who as (
        select u.id, u.full_name from users u where u.id = ${ownerId} and u.is_active and ${roleHasKey(sql`u`, 'proposals')}
      ), p as (
        update proposals set owner_id = who.id, updated_at = now() from who where proposals.id = ${id} returning proposals.id
      ), l as (
        insert into proposal_logs (tenant_id, proposal_id, action, actor_id, actor_name, details)
        select ${tenantSql}, p.id, 'assigned', ${userId}::uuid, (select full_name from users where id = ${userId}::uuid),
               jsonb_build_object('to', who.full_name)
          from p, who
      )
      select id from p`);
    return rows.length > 0;
  }

  /** People who can open the menu, for Assigned to. */
  async people(tx: TenantTx): Promise<{ id: string; fullName: string }[]> {
    const { rows } = await tx.execute<{ id: string; fullName: string }>(sql`
      select u.id, u.full_name as "fullName" from users u
       where u.is_active and ${roleHasKey(sql`u`, 'proposals')} order by u.full_name`);
    return rows;
  }

  /** Deletes a draft that was never sent; anything sent is only archived. */
  async remove(tx: TenantTx, id: string, memberId: string | null): Promise<boolean> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      delete from proposals p where p.id = ${id} and p.status = 'draft' and p.version_no = 0 ${visible(memberId)} returning p.id`);
    return rows.length > 0;
  }

  /** Clients and companies to address a document to, by name, contact, email or phone: at most 20. */
  async customers(tx: TenantTx, kinds: Customer['kind'][], q?: string, only?: { kind: Customer['kind']; id: string }): Promise<Customer[]> {
    const like = q ? contains(q) : null;
    const parts: SQL[] = [];
    if (kinds.includes('client')) {
      parts.push(sql`
        select c.id, 'client' as kind, c.name, null::text as contact, c.email, c.phone, c.gstin, c.state_code as "stateCode", c.updated_at
          from clients c where true
          ${only ? sql`and c.id = ${only.id}` : sql``}
          ${like ? sql`and (c.name ilike ${like} or c.email ilike ${like} or c.phone ilike ${like})` : sql``}`);
    }
    if (kinds.includes('company')) {
      parts.push(sql`
        select c.id, 'company' as kind, c.name, c.contact_name as contact, c.email, c.phone, c.gstin, c.state_code as "stateCode", c.updated_at
          from companies c where true
          ${only ? sql`and c.id = ${only.id}` : sql``}
          ${like ? sql`and (c.name ilike ${like} or c.contact_name ilike ${like} or c.email ilike ${like} or c.phone ilike ${like})` : sql``}`);
    }
    if (!parts.length) return [];
    const { rows } = await tx.execute<Customer & Record<string, unknown>>(sql`
      select id, kind, name, contact, email, phone, gstin, "stateCode"
        from (${sql.join(parts, sql` union all `)}) x order by updated_at desc, id limit 20`);
    return rows;
  }

  /** A deal's customer, when this person can see the deal: theirs, in a pipeline they can open. */
  async dealCustomer(tx: TenantTx, dealId: string, memberId: string | null): Promise<{ clientId: string | null; companyId: string | null } | null> {
    const { rows } = await tx.execute<{ clientId: string | null; companyId: string | null }>(sql`
      select d.client_id as "clientId", d.company_id as "companyId" from crm_deals d
       where d.id = ${dealId}
         ${memberId === null ? sql`` : sql`and d.owner_id = ${memberId} and exists (
             select 1 from crm_pipeline_users pu where pu.pipeline_id = d.pipeline_id and pu.user_id = ${memberId})`}`);
    return rows[0] ?? null;
  }

  /** The company's print details before any document exists: prefix, GSTIN and state. */
  async seller(tx: TenantTx): Promise<{ docPrefix: string | null; gstin: string | null; stateCode: string }> {
    const { rows } = await tx.execute<{ docPrefix: string | null; gstin: string | null; stateCode: string }>(sql`
      select doc_prefix as "docPrefix", gstin, state_code as "stateCode" from organisation_settings`);
    return rows[0] ?? { docPrefix: null, gstin: null, stateCode: '32' };
  }
}
