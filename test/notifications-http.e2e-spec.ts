/** The notification routes over HTTP: sign-in needed, validation, and Owner-only switches. Removes its company afterwards. */
import { randomUUID } from 'node:crypto';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { loadEnv } from '../src/db/load-env.js';
import { pgPoolConfig } from '../src/db/pg-config.js';
import { tenants, users } from '../src/db/schema.js';

loadEnv();

describe('notifications over HTTP', { timeout: 60_000 }, () => {
  const pool = new Pool(pgPoolConfig());
  const db = drizzle({ client: pool });
  const email = `notify-http-${randomUUID().slice(0, 8)}@example.test`;
  let app: NestFastifyApplication;
  let cookie = '';

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { cookie, origin: 'http://localhost:5173' },
      ...(payload ? { payload } : {}),
    });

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
    expect((await call('GET', '/notifications')).statusCode).toBe(401);

    const signUp = await call('POST', '/auth/sign-up', {
      companyName: 'Notify HTTP',
      fullName: 'Http Owner',
      email,
      password: 'Sample@2026x',
    });
    expect(signUp.statusCode, signUp.body).toBeLessThan(300);
    cookie = signUp.cookies.map((c) => `${c.name}=${c.value}`).join('; ');

    expect((await call('GET', '/notifications?limit=20')).json()).toEqual({ items: [], total: 0, unreadCount: 0 });
    expect((await call('GET', '/notifications?unreadOnly=maybe')).statusCode).toBe(400);
    expect((await call('GET', '/notifications?limit=101')).statusCode).toBe(400);
    expect((await call('POST', '/notifications/read', { all: true })).statusCode).toBe(204);
    expect((await call('POST', '/notifications/read', { ids: ['nope'] })).statusCode).toBe(400);
    expect((await call('PATCH', `/notifications/${randomUUID()}/read`)).statusCode).toBe(404);
    expect((await call('DELETE', `/notifications/${randomUUID()}`)).statusCode).toBe(404);

    expect((await call('PATCH', '/notifications/switches/tasks.status', { enabled: false })).json()).toEqual({
      key: 'tasks.status',
      enabled: false,
    });
    expect((await call('PATCH', '/notifications/switches/nope', { enabled: false })).statusCode).toBe(400);
    const switches = (await call('GET', '/notifications/switches')).json().items as { key: string; enabled: boolean }[];
    expect(switches.filter((s) => !s.enabled).map((s) => s.key)).toEqual(['tasks.status']);

    // The inbox is for everyone; the switches are the Owner's.
    await db.execute(sql`update users set role = 'staff' where email = ${email}`);
    expect((await call('GET', '/notifications')).statusCode).toBe(200);
    expect((await call('GET', '/notifications/switches')).statusCode).toBe(403);
    expect((await call('PATCH', '/notifications/switches/tasks.status', { enabled: true })).statusCode).toBe(403);
  });
});
