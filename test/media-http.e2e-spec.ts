/** Uploading to Media over HTTP, files held in memory: what's accepted, what's stored, and who may. */
import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { InMemoryDisk, STORAGE_MODULE_OPTIONS } from '@nestjs/storage';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { loadEnv } from '../src/db/load-env.js';
import { pgPoolConfig } from '../src/db/pg-config.js';
import { tenants, users } from '../src/db/schema.js';

loadEnv();

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('media over HTTP', { timeout: 60_000 }, () => {
  const pool = new Pool(pgPoolConfig());
  const db = drizzle({ client: pool });
  const disk = new InMemoryDisk({ signedUrls: { baseUrl: 'http://files.test/', keys: ['k'.repeat(32)] } });
  const email = `media-http-${randomUUID().slice(0, 8)}@example.test`;
  let app: NestFastifyApplication;
  let cookie = '';

  const headers = () => ({ cookie, origin: 'http://localhost:5173' });
  const send = (path: string, files: { field: string; name: string; type: string; body: Buffer }[]) => {
    const boundary = `b${randomUUID()}`;
    const payload = Buffer.concat([
      ...files.flatMap((f) => [
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`),
        f.body,
        Buffer.from('\r\n'),
      ]),
      Buffer.from(`--${boundary}--\r\n`),
    ]);
    return app.inject({
      method: 'POST', url: `/api/v1${path}`, payload,
      headers: { ...headers(), 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
  };
  const image = (field = 'file') => ({ field, name: 'hero.png', type: 'image/png', body: PNG });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(STORAGE_MODULE_OPTIONS)
      .useValue({ default: 'files', disks: { files: disk } })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 60_000);

  afterAll(async () => {
    const [user] = await db.select({ tenantId: users.tenantId }).from(users).where(eq(users.email, email));
    if (user) await db.delete(tenants).where(eq(tenants.id, user.tenantId)); // cascades
    await app.close();
    await pool.end();
  }, 60_000);

  it('uploads, lists and removes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/media' })).statusCode).toBe(401);
    const signUp = await app.inject({
      method: 'POST', url: '/api/v1/auth/sign-up', headers: headers(),
      payload: { companyName: 'Media HTTP', fullName: 'Http Owner', email, password: 'Sample@2026x' },
    });
    cookie = signUp.cookies.map((c) => `${c.name}=${c.value}`).join('; ');

    const made = await send('/media?folder=proposals&width=1&height=1', [image(), image('thumb')]);
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json()).toMatchObject({ name: 'hero.png', folder: 'proposals', width: 1, size: PNG.length, canRemove: true });
    expect(disk.keys()).toHaveLength(2);
    expect(made.json().key).toMatch(/^tenants\/[\w-]+\/media\/[\w-]+\.png$/);

    // The older upload address lands in Media too.
    expect((await send('/proposals/images', [image()])).json()).toMatchObject({ folder: 'proposals', url: expect.any(String) });
    expect(disk.keys()).toHaveLength(3);

    // Refused, with nothing left behind: not an image, no file, a folder uploads can't choose.
    const fake = { field: 'file', name: 'x.png', type: 'image/png', body: Buffer.from('<script>1</script>') };
    expect((await send('/media?folder=proposals', [fake])).statusCode).toBeGreaterThanOrEqual(400);
    expect((await send('/media?folder=proposals', [])).statusCode).toBe(400);
    expect((await send('/media?folder=organisation', [image()])).statusCode).toBe(400);
    expect((await send('/media?folder=proposals', [{ ...image(), body: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]) }])).statusCode).toBe(413);
    expect(disk.keys()).toHaveLength(3);

    const list = (path = '') => app.inject({ method: 'GET', url: `/api/v1/media${path}`, headers: headers() });
    expect((await list('?folder=proposals')).json()).toMatchObject({ page: 1, hasMore: false, items: [{}, {}] });
    const archive = () =>
      app.inject({ method: 'PATCH', url: `/api/v1/media/${made.json().id}/archive`, headers: headers(), payload: { archived: true } });
    expect((await archive()).statusCode).toBe(204);
    expect((await list()).json().items).toHaveLength(1);

    // Staff who can't create documents, and don't have the Media menu, get nothing.
    await db.execute(sql`update users set role = 'staff'::member_role where email = ${email}`);
    expect((await list()).statusCode).toBe(200);
    await db.execute(sql`
      delete from role_access ra using access_items ai, users u
       where ai.id = ra.access_item_id and ai.key in ('media', 'proposals.create') and u.email = ${email} and ra.tenant_id = u.tenant_id`);
    expect((await list()).statusCode).toBe(403);
    expect((await send('/media?folder=proposals', [image()])).statusCode).toBe(403);
  });
});
