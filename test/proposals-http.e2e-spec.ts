/** The proposals routes over HTTP: sign-in, validation, and who may do what by role. Removes its company afterwards. */
import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { loadEnv } from '../src/db/load-env.js';
import { pgPoolConfig } from '../src/db/pg-config.js';
import { tenants, users } from '../src/db/schema.js';

loadEnv();

describe('proposals over HTTP', { timeout: 60_000 }, () => {
  const pool = new Pool(pgPoolConfig());
  const db = drizzle({ client: pool });
  const email = `proposals-http-${randomUUID().slice(0, 8)}@example.test`;
  let app: NestFastifyApplication;
  let cookie = '';

  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { cookie, origin: 'http://localhost:5173' },
      ...(payload ? { payload } : {}),
    });
  const setRole = (role: string) => db.execute(sql`update users set role = ${role}::member_role where email = ${email}`);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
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

  it('answers each route as documented', async () => {
    expect((await call('GET', '/proposals')).statusCode).toBe(401);
    const signUp = await call('POST', '/auth/sign-up', {
      companyName: 'Proposals HTTP', fullName: 'Http Owner', email, password: 'Sample@2026x',
    });
    expect(signUp.statusCode, signUp.body).toBeLessThan(300);
    cookie = signUp.cookies.map((c) => `${c.name}=${c.value}`).join('; ');

    // A client's tax details: checked, and blank clears them.
    const client = (await call('POST', '/clients', { name: 'Asha', email: 'asha@example.test', stateCode: '29', gstin: '' })).json();
    expect(client).toMatchObject({ stateCode: '29', gstin: null });
    expect((await call('PATCH', `/clients/${client.id}`, { gstin: '29ABC' })).statusCode).toBe(400);
    expect((await call('PATCH', `/clients/${client.id}`, { stateCode: '' })).json().stateCode).toBeNull();

    expect((await call('GET', '/proposals?status=nope')).statusCode).toBe(400);
    expect((await call('POST', '/proposals', { kind: 'quote' })).statusCode).toBe(400);
    expect((await call('GET', '/proposals/customers?q=ash')).json().items).toHaveLength(1);
    const made = await call('POST', '/proposals', { kind: 'proposal', clientId: client.id });
    expect(made.statusCode, made.body).toBe(201);
    const path = `/proposals/${made.json().id}`;
    const doc = (await call('GET', path)).json();
    // No prefix set: the company name's initials.
    expect(doc.code).toMatch(/^PH-20\d\d-0001$/);

    const body = {
      revision: doc.revision, title: 'Pitch', buyer: doc.document.buyer, validUntil: doc.document.validUntil, items: [],
      notes: '', terms: '', sealId: null, signatureId: null, pages: doc.document.pages, design: doc.document.design,
    };
    expect((await call('PUT', path, { ...body, pages: [{ id: 'x', title: '', blocks: [{ id: 'y', type: 'html', data: {} }] }] })).statusCode).toBe(400);
    const saved = await call('PUT', path, body);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await call('PUT', path, body)).statusCode).toBe(409);
    const { revision } = saved.json();

    // By default Staff write, but don't send, archive or assign.
    await setRole('staff');
    expect((await call('GET', path)).statusCode).toBe(200);
    expect((await call('POST', `${path}/status`, { status: 'sent', revision })).statusCode).toBe(403);
    expect((await call('PATCH', `${path}/archive`, { archived: true })).statusCode).toBe(403);
    expect((await call('PATCH', `${path}/owner`, { ownerId: randomUUID() })).statusCode).toBe(403);
    expect((await call('GET', '/proposals/people')).statusCode).toBe(403);

    await setRole('manager');
    const sent = await call('POST', `${path}/status`, { status: 'sent', revision });
    expect(sent.statusCode, sent.body).toBe(200);
    expect((await call('GET', `${path}/versions/1`)).json().title).toBe('Pitch');
    expect((await call('GET', `${path}/versions/2`)).statusCode).toBe(404);
    expect((await call('DELETE', path)).statusCode).toBe(409);

    // Without the menu, nothing.
    await db.execute(sql`
      delete from role_access ra using access_items ai, users u
       where ai.id = ra.access_item_id and ai.key = 'proposals' and u.email = ${email} and ra.tenant_id = u.tenant_id`);
    expect((await call('GET', '/proposals')).statusCode).toBe(403);
  });
});
