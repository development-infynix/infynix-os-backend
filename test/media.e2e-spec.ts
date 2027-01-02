/**
 * Media against a real database: uploads are listed by folder, Organisation's
 * files follow its settings, and a document may only use the company's own plain
 * images. Also the migration's backfill. Two throwaway companies, removed afterwards.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { AccessService } from '../src/access/access.service.js';
import { loadEnv } from '../src/db/load-env.js';
import { pgPoolConfig } from '../src/db/pg-config.js';
import { clients, mediaFiles, organisationSettings, proposals, tenants, users } from '../src/db/schema.js';
import { TenantDb } from '../src/db/tenant-db.js';
import { MediaRepository } from '../src/media/media.repository.js';
import { MediaService } from '../src/media/media.service.js';
import { OrganisationRepository } from '../src/organisation/organisation.repository.js';
import type { SaveProposal } from '../src/proposals/document.schema.js';
import { ProposalsRepository } from '../src/proposals/proposals.repository.js';
import { ProposalsService } from '../src/proposals/proposals.service.js';
import type { Actor } from '../src/tenancy/tenancy.types.js';

loadEnv();

describe('media', { timeout: 30_000 }, () => {
  const pool = new Pool(pgPoolConfig());
  const db = drizzle({ client: pool });
  const tenantDb = new TenantDb(db);
  const deleted: string[] = [];
  const disk = { signedUrl: async (key: string) => `signed:${key}`, delete: async (key: string) => void deleted.push(key) };
  const repository = new MediaRepository();
  const media = new MediaService(tenantDb, repository, disk as never);
  const organisation = new OrganisationRepository();
  const access = { keysFor: async () => ['clients'] } as unknown as AccessService;
  const documents = new ProposalsService(tenantDb, new ProposalsRepository(), access, repository, disk as never);
  const tag = randomUUID().slice(0, 8);
  let owner: Actor, staff: Actor, stranger: Actor;

  const key = (actor: Actor, folder = 'media') => `tenants/${actor.tenant.id}/${folder}/${randomUUID()}.png`;
  const stored = (fileKey: string, originalname = 'photo.png', size = 1000) =>
    ({ key: fileKey, originalname, size, contentType: 'image/png' }) as never;
  const upload = (actor: Actor, name = 'photo.png') =>
    media.add(actor, { file: stored(key(actor), name), thumb: stored(key(actor)), folder: 'proposals', width: 800, height: 600 });
  const names = async (actor: Actor, query: object = {}) => (await media.list(actor, { page: 1, ...query })).items.map((i) => i.name);

  async function proposal() {
    const [client] = await db.insert(clients)
      .values({ tenantId: owner.tenant.id, name: 'Asha', email: `${randomUUID()}@example.test` }).returning();
    const doc = await documents.get(owner, (await documents.create(owner, { kind: 'proposal', clientId: client.id })).id);
    const body = (coverKey: string | null, revision = doc.revision): SaveProposal => ({
      revision, title: 'Pitch', buyer: doc.document.buyer, validUntil: null, items: [], notes: '', terms: '',
      sealId: null, signatureId: null, pages: [], design: { ...doc.document.design, coverKey },
    });
    return { id: doc.id, body };
  }

  beforeAll(async () => {
    const person = async (tenant: typeof tenants.$inferSelect, role: 'owner' | 'staff', n: string) => {
      const [user] = await db.insert(users)
        .values({ email: `${n}-${tag}@example.test`, fullName: n, passwordHash: 'x', tenantId: tenant.id, role }).returning();
      return { user, tenant } as unknown as Actor;
    };
    const [a, b] = await db.insert(tenants).values([{ name: `Media ${tag}` }, { name: `Other ${tag}` }]).returning();
    owner = await person(a, 'owner', 'm-owner');
    staff = await person(a, 'staff', 'm-staff');
    stranger = await person(b, 'owner', 'm-stranger');
  });

  afterAll(async () => {
    const ids = [owner, stranger].filter(Boolean).map((a) => a.tenant.id);
    if (ids.length) {
      await db.delete(users).where(inArray(users.tenantId, ids));
      await db.delete(tenants).where(inArray(tenants.id, ids));
    }
    await pool.end();
  });

  it('lists uploads by folder and name, to the whole company only', async () => {
    const made = await upload(staff, 'Hero shot.png');
    expect(made).toMatchObject({ folder: 'proposals', width: 800, canRemove: true });
    expect(made.thumbUrl).not.toBe(made.url);
    expect(await names(owner)).toContain('Hero shot.png');
    expect(await names(owner, { q: 'hero' })).toEqual(['Hero shot.png']);
    expect(await names(owner, { q: '%' })).toEqual([]);
    expect(await names(owner, { folder: 'quotes' })).toEqual([]);
    expect(await names(stranger)).toEqual([]);
  });

  it('lets people remove their own, and the Owner anyone’s', async () => {
    const mine = await upload(owner, 'owners.png');
    await expect(media.setArchived(staff, mine.id, true)).rejects.toMatchObject({ status: 404 });
    await media.setArchived(owner, mine.id, true);
    expect(await names(owner)).not.toContain('owners.png');
    const theirs = await upload(staff, 'staffs.png');
    await media.setArchived(owner, theirs.id, true);
    await media.setArchived(staff, theirs.id, false);
    expect(await names(staff)).toContain('staffs.png');
  });

  it('doesn’t keep a file it couldn’t list', async () => {
    const file = stored(key(owner));
    const thumb = stored(key(owner), 't.png', 900_000);
    await expect(media.add(owner, { file, thumb, folder: 'proposals' })).rejects.toMatchObject({ status: 400 });
    expect(deleted).toEqual(expect.arrayContaining([(file as { key: string }).key, (thumb as { key: string }).key]));
  });

  it('keeps Organisation’s folder in step, without offering seals and signatures', async () => {
    const { tenant, user } = owner;
    const logo = (n: string) => ({ key: key(owner, 'organisation'), name: n, size: 10, contentType: 'image/png' });
    const first = logo('first.png');
    const second = logo('second.png');
    const sealKey = key(owner, 'organisation');
    await tenantDb.run(tenant.id, async (tx) => {
      await organisation.setLogo(tx, tenant.id, user.id, first);
      await organisation.setLogo(tx, tenant.id, user.id, second);
      const seal = await organisation.addImage(tx, {
        tenantId: tenant.id, userId: user.id, kind: 'seal', title: 'Round', key: sealKey, name: 's.png', size: 5, contentType: 'image/png', max: 10,
      });
      await organisation.renameImage(tx, seal!.id, 'Oval');
    });
    expect(await names(owner, { folder: 'organisation' })).toEqual(['second.png']);
    const [seal] = await db.select().from(mediaFiles).where(eq(mediaFiles.fileKey, sealKey));
    expect(seal).toMatchObject({ kind: 'seal', name: 'Oval', folder: 'organisation', archivedAt: null });

    const { id, body } = await proposal();
    await expect(documents.save(owner, id, body(sealKey))).rejects.toMatchObject({ status: 400 });
    await expect(documents.save(owner, id, body(first.key))).rejects.toMatchObject({ status: 400 });
    await documents.save(owner, id, body(second.key));
    // In a document now, so replacing it must keep its file.
    expect(await tenantDb.run(tenant.id, (tx) => organisation.logoPrinted(tx, second.key))).toBe(true);
    expect(await tenantDb.run(tenant.id, (tx) => organisation.logoPrinted(tx, first.key))).toBe(false);
  });

  it('only lets a document use the company’s own images', async () => {
    const { id, body } = await proposal();
    const theirs = await upload(stranger);
    await expect(documents.save(owner, id, body(theirs.key))).rejects.toMatchObject({ status: 400 });
    await expect(documents.save(owner, id, body(key(owner, 'reports/x')))).rejects.toMatchObject({ status: 400 });
    const own = await upload(owner);
    const { revision } = await documents.save(owner, id, body(own.key));
    // Removed from Media: the document still has it, and still saves.
    await media.setArchived(owner, own.id, true);
    await documents.save(owner, id, body(own.key, revision));
    expect((await documents.get(owner, id)).document.files[own.key]).toBe(`signed:${own.key}`);
  });

  it('the migration lists what was uploaded before it, once', async () => {
    const { id } = await proposal();
    const cover = key(owner, 'proposals');
    const inPage = key(owner, 'proposals');
    await db.update(proposals).set({
      design: sql`jsonb_set(design, '{coverKey}', ${JSON.stringify(cover)}::jsonb)`,
      pages: sql`${JSON.stringify([{ blocks: [{ type: 'image', data: { key: inPage } }, { type: 'image', data: { key: null } }, { type: 'richText', data: {} }] }])}::jsonb`,
    }).where(eq(proposals.id, id));
    await db.delete(mediaFiles).where(eq(mediaFiles.tenantId, owner.tenant.id));
    const dir = readdirSync('drizzle').find((d) => d.endsWith('_media_files'))!;
    const backfill = readFileSync(`drizzle/${dir}/migration.sql`, 'utf8')
      .split('--> statement-breakpoint').filter((s) => /^\s*(--.*\n)*\s*INSERT INTO/.test(s));
    expect(backfill).toHaveLength(3);
    for (let round = 0; round < 2; round++) for (const statement of backfill) await db.execute(sql.raw(statement));
    const rows = await db.select().from(mediaFiles).where(eq(mediaFiles.tenantId, owner.tenant.id));
    const [settings] = await db.select().from(organisationSettings).where(eq(organisationSettings.tenantId, owner.tenant.id));
    const keys = rows.map((r) => r.fileKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining([cover, inPage, settings.logoKey]));
    expect(rows.find((r) => r.fileKey === cover)).toMatchObject({ folder: 'proposals', size: null, contentType: 'image/png' });
  });
});
