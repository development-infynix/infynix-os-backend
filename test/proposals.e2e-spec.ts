/**
 * Quotes and proposals against a real database: numbering, who sees what, the
 * revision check, frozen versions and the deal's history. Two throwaway
 * companies, removed afterwards.
 */
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { AccessService } from '../src/access/access.service.js';
import { loadEnv } from '../src/db/load-env.js';
import { pgPoolConfig } from '../src/db/pg-config.js';
import {
  clients, crmDealLogs, crmDeals, crmPipelines, crmPipelineStages, crmPipelineUsers, organisationSettings,
  proposalNumbers, proposalVersions, tenants, users,
} from '../src/db/schema.js';
import { TenantDb } from '../src/db/tenant-db.js';
import { MediaRepository } from '../src/media/media.repository.js';
import type { SaveProposal } from '../src/proposals/document.schema.js';
import { ProposalsRepository } from '../src/proposals/proposals.repository.js';
import { ProposalsService } from '../src/proposals/proposals.service.js';
import type { Actor } from '../src/tenancy/tenancy.types.js';

loadEnv();

describe('Proposals & quotes', { timeout: 30_000 }, () => {
  const pool = new Pool(pgPoolConfig());
  const db = drizzle({ client: pool });
  const access = { keysFor: async () => ['clients', 'companies'] } as unknown as AccessService;
  const disk = { signedUrl: async (key: string) => `signed:${key}` };
  const service = new ProposalsService(new TenantDb(db), new ProposalsRepository(), access, new MediaRepository(), disk as never);
  const tag = randomUUID().slice(0, 8);
  let owner: Actor, staff: Actor, other: Actor, stranger: Actor;
  let clientId: string, dealId: string, staffDealId: string;

  const india = new Date(Date.now() + 5.5 * 3600_000);
  const year = india.getUTCMonth() >= 3 ? india.getUTCFullYear() : india.getUTCFullYear() - 1;

  async function company(name: string) {
    const [tenant] = await db.insert(tenants).values({ name }).returning();
    const person = async (role: 'owner' | 'staff', n: string) => {
      const [user] = await db.insert(users)
        .values({ email: `${n}-${tag}@example.test`, fullName: n, passwordHash: 'x', tenantId: tenant.id, role }).returning();
      return { user, tenant } as unknown as Actor;
    };
    return { tenant, person };
  }

  const edit = (doc: Awaited<ReturnType<typeof service.get>>, over: Partial<SaveProposal> = {}): SaveProposal => ({
    revision: doc.revision, title: doc.title, buyer: doc.document.buyer, validUntil: doc.document.validUntil,
    items: [{ id: 'a', name: 'Website', description: '', group: '', qty: 1, unitPrice: 1000, discountPct: 0, taxPct: 18, recurrence: 'one_time' }],
    notes: '', terms: '', sealId: null, signatureId: null, pages: doc.document.pages, design: doc.document.design, ...over,
  });
  const quote = async (actor = owner, target: object = { clientId }) =>
    service.get(actor, (await service.create(actor, { kind: 'quote', ...target })).id);

  beforeAll(async () => {
    const a = await company(`Infynix ${tag}`);
    owner = await a.person('owner', 'owner');
    staff = await a.person('staff', 'staff');
    other = await a.person('staff', 'other');
    stranger = await (await company(`Other ${tag}`)).person('owner', 'stranger');
    const tenantId = a.tenant.id;
    await db.insert(organisationSettings).values({ tenantId, docPrefix: 'INF', gstin: '32ABCDE1234F1ZX', stateCode: '32' });
    const made = await db.insert(clients).values([
      { tenantId, name: 'Asha', email: `asha-${tag}@example.test`, stateCode: '29' },
      { tenantId, name: 'Ravi', email: `ravi-${tag}@example.test` },
    ]).returning();
    clientId = made[0].id;
    const [pipeline] = await db.insert(crmPipelines).values({ tenantId, name: 'Sales' }).returning();
    const [stage] = await db.insert(crmPipelineStages).values({ tenantId, pipelineId: pipeline.id, name: 'New', position: 0 }).returning();
    await db.insert(crmPipelineUsers).values({ tenantId, pipelineId: pipeline.id, userId: staff.user.id });
    const deals = await db.insert(crmDeals).values([
      { tenantId, pipelineId: pipeline.id, stageId: stage.id, clientId: made[0].id },
      { tenantId, pipelineId: pipeline.id, stageId: stage.id, clientId: made[1].id, ownerId: staff.user.id, assignmentSource: 'manual' },
    ]).returning();
    [dealId, staffDealId] = deals.map((d) => d.id);
  });

  afterAll(async () => {
    const ids = [owner, stranger].filter(Boolean).map((a) => a.tenant.id);
    if (ids.length) {
      await db.delete(crmDeals).where(inArray(crmDeals.tenantId, ids));
      await db.delete(users).where(inArray(users.tenantId, ids));
      await db.delete(tenants).where(inArray(tenants.id, ids));
    }
    await pool.end();
  });

  it('numbers documents by financial year, past 9999 too', async () => {
    const first = await quote();
    const second = await quote();
    expect(first.code).toBe(`INF-${year}-0001`);
    expect(second.code).toBe(`INF-${year}-0002`);
    await db.update(proposalNumbers).set({ value: 9999 }).where(eq(proposalNumbers.tenantId, owner.tenant.id));
    expect((await quote()).code).toBe(`INF-${year}-10000`);
  });

  it('starts a proposal with no cover, only a blank one to create', async () => {
    const { id } = await service.create(owner, { kind: 'proposal', clientId });
    const { design } = (await service.get(owner, id)).document;
    expect(design.cover).toBe(false);
    expect(design.canvas).toMatchObject({ elements: [], background: { color: '#ffffff', key: null } });
  });

  it('copies the customer, and charges IGST to another state', async () => {
    const doc = await quote();
    expect(doc.document.buyer).toMatchObject({ name: 'Asha', stateCode: '29' });
    await service.save(owner, doc.id, edit(doc));
    const saved = await service.get(owner, doc.id);
    expect(saved.document.totals).toMatchObject({ igst: '180.00', cgst: '0.00', total: '1180.00' });
  });

  it('refuses a save made from an older copy, and merges edits in the history', async () => {
    const doc = await quote();
    const { revision } = await service.save(owner, doc.id, edit(doc));
    await expect(service.save(owner, doc.id, edit(doc))).rejects.toMatchObject({ status: 409 });
    await service.save(owner, doc.id, { ...edit(doc), revision, title: 'Again' });
    const after = await service.get(owner, doc.id);
    expect(after.title).toBe('Again');
    expect(after.logs.map((l) => l.action)).toEqual(['edited', 'created']);
  });

  it('freezes what was sent, and revises into a new version', async () => {
    const doc = await quote();
    await expect(service.setStatus(owner, doc.id, 'sent', doc.revision)).rejects.toMatchObject({ status: 400 });
    const { revision } = await service.save(owner, doc.id, edit(doc));
    const sent = await service.setStatus(owner, doc.id, 'sent', revision);
    expect(sent).toMatchObject({ status: 'sent', versionNo: 1 });
    await expect(service.save(owner, doc.id, edit(sent))).rejects.toMatchObject({ status: 409 });

    const draft = await service.setStatus(owner, doc.id, 'draft', sent.revision);
    const again = await service.save(owner, doc.id, { ...edit(draft), title: 'Version two' });
    expect((await service.version(owner, doc.id, 1)).title).toBe(doc.title);
    const resent = await service.setStatus(owner, doc.id, 'sent', again.revision);
    expect(resent).toMatchObject({ versionNo: 2, title: 'Version two' });
    expect((await service.version(owner, doc.id, 1)).title).toBe(doc.title);

    // The app's database role can't rewrite a sent version.
    await expect(new TenantDb(db).run(owner.tenant.id, (tx) =>
      tx.update(proposalVersions).set({ versionNo: 9 }).where(eq(proposalVersions.proposalId, doc.id)),
    )).rejects.toThrow();
    await expect(service.remove(owner, doc.id)).rejects.toMatchObject({ status: 409 });
  });

  it('reads a sent document as expired after its date, and still accepts it', async () => {
    const doc = await quote();
    const { revision } = await service.save(owner, doc.id, edit(doc));
    const sent = await service.setStatus(owner, doc.id, 'sent', revision);
    await pool.query(`update proposals set valid_until = '2020-01-01' where id = $1`, [doc.id]);
    expect((await service.get(owner, doc.id)).status).toBe('expired');
    const { items } = await service.list(owner, { page: 1, pageSize: 25, status: 'expired' });
    expect(items.map((i) => i.id)).toEqual([doc.id]);
    expect((await service.setStatus(owner, doc.id, 'accepted', sent.revision)).status).toBe('accepted');
  });

  it('shows staff only what they created or are assigned, and nothing across companies', async () => {
    const mine = await quote(staff);
    const owners = await quote();
    await expect(service.get(other, mine.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.get(staff, owners.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.get(stranger, owners.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.create(stranger, { kind: 'quote', clientId })).rejects.toMatchObject({ status: 404 });
    expect((await service.list(staff, { page: 1, pageSize: 25 })).items.map((i) => i.id)).toEqual([mine.id]);
    // Staff here don't hold the menu, so they can't be assigned one.
    await expect(service.assign(owner, owners.id, other.user.id)).rejects.toMatchObject({ status: 400 });
    expect((await service.assign(owner, mine.id, owner.user.id)).owner?.id).toBe(owner.user.id);
  });

  it('links to a deal: only one the person can see, logged there, and Won is left alone', async () => {
    await expect(quote(staff, { dealId })).rejects.toMatchObject({ status: 404 });
    const doc = await quote(staff, { dealId: staffDealId });
    expect(doc.document.buyer.name).toBe('Ravi');
    const { revision } = await service.save(staff, doc.id, edit(doc));
    const sent = await service.setStatus(staff, doc.id, 'sent', revision);
    await service.setStatus(staff, doc.id, 'accepted', sent.revision);
    const logs = await db.select().from(crmDealLogs).where(eq(crmDealLogs.dealId, staffDealId)).orderBy(crmDealLogs.createdAt);
    expect(logs.map((l) => l.action).filter((a) => a.startsWith('proposal'))).toEqual(['proposal_created', 'proposal_sent', 'proposal_accepted']);
    const [deal] = await db.select().from(crmDeals).where(eq(crmDeals.id, staffDealId));
    expect(deal.status).toBe('new');
    expect((await service.forDeal(staff, staffDealId)).items).toHaveLength(1);

    // The document outlives its deal.
    await db.delete(crmDeals).where(eq(crmDeals.id, staffDealId));
    expect((await service.get(staff, doc.id)).deal).toBeNull();
  });

  it('refuses another company’s files, and lists customers and people', async () => {
    const doc = await quote();
    const key = `tenants/${stranger.tenant.id}/proposals/x.png`;
    await expect(service.save(owner, doc.id, edit(doc, { design: { ...doc.document.design, coverKey: key } }))).rejects.toMatchObject({ status: 400 });
    expect((await service.customers(owner, 'ash')).items.map((c) => c.name)).toEqual(['Asha']);
    expect((await service.people(owner)).items.map((p) => p.id)).toEqual([owner.user.id]);
  });

  it('archives, restores, duplicates and deletes', async () => {
    const doc = await quote();
    await service.setArchived(owner, doc.id, true);
    await expect(service.save(owner, doc.id, edit(doc))).rejects.toMatchObject({ status: 409 });
    expect((await service.list(owner, { page: 1, pageSize: 25, status: 'archived' })).items.map((i) => i.id)).toEqual([doc.id]);
    await service.setArchived(owner, doc.id, false);
    const copy = await service.duplicate(owner, doc.id);
    const copied = await service.get(owner, copy.id);
    expect(copied.code).not.toBe(doc.code);
    expect(copied.logs[0]).toMatchObject({ action: 'duplicated', details: { from: doc.code } });
    await service.remove(owner, copy.id);
    await expect(service.get(owner, copy.id)).rejects.toMatchObject({ status: 404 });
  });
});
