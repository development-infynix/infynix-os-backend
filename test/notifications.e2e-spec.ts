/**
 * Notifications (docs/notification-plan.md, Phase 1) against the real
 * database: who is told about calendar, report, payment and deal-owner
 * changes, failures found on read, the inbox's own-rows rule, and the Owner's
 * switches. Needs the `notifications` migration. Creates throwaway companies
 * and removes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AccessRepository } from '../src/access/access.repository.js';
import { AccessService } from '../src/access/access.service.js';
import { seedRoleDefaults } from '../src/access/permissions.js';
import { CalendarRepository } from '../src/calendar/calendar.repository.js';
import { CalendarService } from '../src/calendar/calendar.service.js';
import { CrmAssignmentRepository } from '../src/crm/crm-assignment.repository.js';
import { CrmAssignmentService } from '../src/crm/crm-assignment.service.js';
import { CrmRepository } from '../src/crm/crm.repository.js';
import { loadEnv } from '../src/db/load-env.js';
import { pgPoolConfig } from '../src/db/pg-config.js';
import { requestContext } from '../src/db/request-context.js';
import {
  clients,
  crmDeals,
  crmPipelines,
  crmPipelineStages,
  crmPipelineUsers,
  notifications,
  tenants,
  users,
} from '../src/db/schema.js';
import { TenantDb } from '../src/db/tenant-db.js';
import { NotificationsRepository } from '../src/notifications/notifications.repository.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PaymentsRepository } from '../src/payments/payments.repository.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { ReportsRepository } from '../src/reports/reports.repository.js';
import type { Actor } from '../src/tenancy/tenancy.types.js';

loadEnv();

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

describe('notifications', { timeout: 60_000 }, () => {
  const pool = new Pool(pgPoolConfig());
  const db = drizzle({ client: pool });
  const tenantDb = new TenantDb(db);
  const inbox = new NotificationsService(tenantDb, new NotificationsRepository());
  const calendar = new CalendarService(
    tenantDb,
    new CalendarRepository(),
    new AccessService(new AccessRepository(db as never), tenantDb),
  );
  const crmRepo = new CrmRepository();
  const payments = new PaymentsService(tenantDb, new PaymentsRepository(), crmRepo);
  const assignment = new CrmAssignmentService(tenantDb, new CrmAssignmentRepository(), crmRepo);
  const reports = new ReportsRepository();
  const tag = randomUUID().slice(0, 8);
  const tenantIds: string[] = [];
  let owner: Actor;
  let manager: Actor;
  let manager2: Actor;
  let staff: Actor;
  let staff2: Actor;
  let outsider: Actor;
  let pipelineId: string;
  let stageId: string;

  async function person(tenantId: string, name: string, role: 'owner' | 'manager' | 'staff') {
    const [row] = await db
      .insert(users)
      .values({ tenantId, role, fullName: name, email: `${name}-${tag}@example.test`, passwordHash: 'x' })
      .returning({ id: users.id });
    return { user: { id: row.id, role, tenantId, fullName: name }, tenant: { id: tenantId } } as unknown as Actor;
  }

  /** What someone's inbox shows, newest first. */
  const list = async (actor: Actor) => (await inbox.list(actor, { page: 1, limit: 50 })).items;
  /** Titles by person after `change`, from empty inboxes. */
  async function told(change: () => Promise<unknown>) {
    await db.delete(notifications).where(inArray(notifications.tenantId, tenantIds));
    await change();
    const rows = await db
      .select({ userId: notifications.userId, title: notifications.title, count: notifications.itemCount })
      .from(notifications)
      .where(inArray(notifications.tenantId, tenantIds));
    const names = new Map([owner, manager, manager2, staff, staff2, outsider].map((p) => [p.user.id, p.user.fullName]));
    return Object.fromEntries(rows.map((row) => [names.get(row.userId) ?? row.userId, row.title]));
  }
  /** Runs work as a signed-in person, as the request interceptor does (database triggers read it). */
  const as = <T>(actor: Actor, work: () => Promise<T>) => requestContext.run({ userId: actor.user.id }, work);

  async function deal(ownerId: string) {
    const [client] = await db
      .insert(clients)
      .values({ tenantId: tenantIds[0], name: 'Acme', email: `${randomUUID()}@example.test` })
      .returning({ id: clients.id });
    const [row] = await db
      .insert(crmDeals)
      .values({ tenantId: tenantIds[0], pipelineId, stageId, clientId: client.id, ownerId } as never)
      .returning({ id: crmDeals.id });
    return row.id;
  }

  beforeAll(async () => {
    const made = await db
      .insert(tenants)
      .values([{ name: `Notify A ${tag}` }, { name: `Notify B ${tag}` }])
      .returning({ id: tenants.id });
    tenantIds.push(...made.map((row) => row.id));
    const [a, b] = tenantIds;
    await db.execute(seedRoleDefaults(a));
    [owner, manager, manager2, staff, staff2, outsider] = await Promise.all([
      person(a, 'owner', 'owner'),
      person(a, 'manager', 'manager'),
      person(a, 'manager2', 'manager'),
      person(a, 'staff', 'staff'),
      person(a, 'staff2', 'staff'),
      person(b, 'outsider', 'owner'),
    ]);
    [{ id: pipelineId }] = await db.insert(crmPipelines).values({ tenantId: a, name: 'Sales' }).returning({ id: crmPipelines.id });
    [{ id: stageId }] = await db
      .insert(crmPipelineStages)
      .values({ tenantId: a, pipelineId, name: 'Lead', position: 0 })
      .returning({ id: crmPipelineStages.id });
    await db
      .insert(crmPipelineUsers)
      .values([manager, manager2, staff, staff2].map((p) => ({ tenantId: a, pipelineId, userId: p.user.id })));
  }, 60_000);

  afterAll(async () => {
    if (tenantIds.length) {
      await db.delete(crmDeals).where(inArray(crmDeals.tenantId, tenantIds));
      await db.delete(tenants).where(inArray(tenants.id, tenantIds)); // cascades
    }
    await pool.end();
  }, 60_000);

  it('tells the whole company about announcements, only when something that matters changes', async () => {
    let id = '';
    const base = { type: 'announcement' as const, title: 'Office closed', description: 'x', durationMinutes: 60 };
    const everyoneElse = (title: string) => ({ owner: title, manager2: title, staff: title, staff2: title });
    expect(
      await told(async () => ({ id } = await calendar.create(manager, { ...base, startsAt: inHours(24) }))),
    ).toEqual(everyoneElse('New announcement'));
    const [item] = await list(staff);
    expect(item).toMatchObject({ kind: 'announcements.posted', actorName: 'manager', readAt: null, entityId: id });
    expect(item.link).toMatch(new RegExp(`^/calendar\\?month=\\d{4}-\\d\\d&date=\\d{4}-\\d\\d-\\d\\d&event=${id}$`));
    expect(item.body).toMatch(/^Office closed · \d{1,2} \w{3}, \d{1,2}:\d\d [AP]M$/);

    // The form sends every field: an unchanged time is not a change (D7).
    const event = await calendar.findOne(manager, id);
    expect(
      await told(() =>
        calendar.update(manager, id, { version: 1, title: 'Closed', startsAt: event.startsAt, durationMinutes: 60 }),
      ),
    ).toEqual({});
    expect(await told(() => calendar.update(manager, id, { version: 2, startsAt: inHours(30) }))).toEqual(
      everyoneElse('Announcement moved'),
    );
    expect(await told(() => calendar.remove(manager, id))).toEqual(everyoneElse('Announcement cancelled'));
    expect((await list(staff))[0].link).toBeNull();
  });

  it('keeps private meetings to the people in them', async () => {
    let id = '';
    const base = { type: 'meeting' as const, title: 'Sync', location: 'Room 1', durationMinutes: 30, startsAt: inHours(5) };
    expect(
      await told(async () => ({ id } = await calendar.create(manager, { ...base, visibility: 'private', memberIds: [staff.user.id] }))),
    ).toEqual({ staff: 'You’re invited to a meeting' });
    // Swap one invitee for another: each hears their own news, the Owner none.
    expect(await told(() => calendar.update(manager, id, { version: 1, memberIds: [staff2.user.id] }))).toEqual({
      staff: 'You’re no longer in a meeting',
      staff2: 'You’re invited to a meeting',
    });
    expect((await list(staff))[0].link).toBeNull();
    // The Owner moves it and adds someone: the creator hears too, the newcomer is only invited.
    expect(
      await told(() =>
        calendar.update(owner, id, { version: 2, location: 'Room 2', memberIds: [staff.user.id, staff2.user.id] }),
      ),
    ).toEqual({ manager: 'Meeting place changed', staff2: 'Meeting place changed', staff: 'You’re invited to a meeting' });
    expect(await told(() => calendar.update(manager, id, { version: 3, action: 'cancel', reason: 'Clash' }))).toEqual({
      staff: 'Meeting cancelled',
      staff2: 'Meeting cancelled',
    });
    expect((await list(staff))[0].body).toContain('Clash');
    expect(await told(() => calendar.update(manager, id, { version: 4, action: 'restore' }))).toEqual({
      staff: 'Meeting is back on',
      staff2: 'Meeting is back on',
    });
    // Opening it isn't news on its own. Open meetings are for everyone.
    expect(await told(() => calendar.update(manager, id, { version: 5, visibility: 'open' }))).toEqual({});
    expect(await told(() => calendar.create(staff, { ...base, visibility: 'open' }))).toEqual(
      Object.fromEntries(['owner', 'manager', 'manager2', 'staff2'].map((name) => [name, 'New meeting'])),
    );
  });

  it('tells the other side of a task about each step, and all three about a handover', async () => {
    let id = '';
    expect(
      await told(async () => ({ id } = await calendar.create(manager, { type: 'task', title: 'Quote', deadline: inHours(48), assigneeId: staff.user.id }))),
    ).toEqual({ staff: 'New task for you' });
    expect(await told(() => calendar.update(manager, id, { version: 1, title: 'Send quote', priority: 'high' }))).toEqual({});
    expect(await told(() => calendar.update(staff, id, { version: 2, action: 'start' }))).toEqual({ manager: 'Task started' });
    expect(await told(() => calendar.update(staff, id, { version: 3, action: 'submit' }))).toEqual({
      manager: 'Task ready for your review',
    });
    expect(await told(() => calendar.update(owner, id, { version: 4, action: 'reject', note: 'Add GST' }))).toEqual({
      manager: 'Task sent back',
      staff: 'Task sent back',
    });
    expect((await list(staff))[0].body).toBe('Send quote · Add GST');
    expect(await told(() => calendar.update(manager, id, { version: 5, deadline: inHours(72) }))).toEqual({
      staff: 'Task has a new deadline',
    });
    expect(await told(() => calendar.update(owner, id, { version: 6, assigneeId: staff2.user.id }))).toEqual({
      manager: 'Task given to someone else',
      staff: 'Task given to someone else',
      staff2: 'Task given to you',
    });
    expect((await list(staff))[0].link).toBeNull();
    expect((await list(manager))[0].link).toContain(id);
    expect(await told(() => calendar.remove(owner, id))).toEqual({ manager: 'Task deleted', staff2: 'Task deleted' });
    // Your own task is no news to you.
    expect(await told(() => calendar.create(staff, { type: 'task', title: 'Mine', deadline: inHours(5) }))).toEqual({});
  });

  it('adds a failed task to both inboxes on read, once per deadline and never twice', async () => {
    await db.delete(notifications).where(inArray(notifications.tenantId, tenantIds));
    const { id } = await calendar.create(manager, { type: 'task', title: 'Late', deadline: inHours(1), assigneeId: staff.user.id });
    await inbox.markManyRead(staff, { all: true });
    const pass = (minutes: number) =>
      db.execute(sql`update calendar_events set starts_at = now() - interval '2 hours', ends_at = now() - make_interval(mins => ${minutes}::int) where id = ${id}`);
    await pass(10);
    const first = await inbox.list(staff, { page: 1, limit: 50 });
    expect(first.unreadCount).toBe(1); // counted by the read that found it
    const failed = first.items.find((item) => item.kind === 'tasks.failed')!;
    expect(failed).toMatchObject({ title: 'Task failed', entityId: id, actorId: null });
    expect(first.total).toBe(first.items.length);
    expect((await list(manager)).map((item) => item.title)).toEqual(['Task failed']);
    expect(await list(owner)).toEqual([]);

    await inbox.dismiss(staff, failed.id);
    expect((await list(staff)).some((item) => item.kind === 'tasks.failed')).toBe(false);
    // A second missed deadline is news again; off, then back on, brings nothing old.
    await pass(5);
    expect((await list(staff)).filter((item) => item.kind === 'tasks.failed')).toHaveLength(1);
    await inbox.setSwitch(owner, 'tasks.failed', false);
    await pass(4);
    expect((await list(manager)).filter((item) => item.kind === 'tasks.failed')).toHaveLength(1);
    await inbox.setSwitch(owner, 'tasks.failed', true);
    expect((await list(manager)).filter((item) => item.kind === 'tasks.failed')).toHaveLength(1);
    await db.execute(sql`update calendar_events set deleted_at = now() where id = ${id}`);
    await db.execute(sql`delete from notification_switches where tenant_id = ${tenantIds[0]}`);
  });

  it('tells a report’s author about each new remark, not about clearing it', async () => {
    const [{ id }] = (
      await db.execute<{ id: string }>(sql`
        insert into reports (tenant_id, report_date, report_items, created_by)
        values (${tenantIds[0]}, current_date, '["Did things"]'::jsonb, ${staff.user.id}) returning id`)
    ).rows;
    const remark = (text: string | null) => () =>
      tenantDb.run(tenantIds[0], (tx) => reports.updateRemarks(tx, id, text, manager.user.id));
    expect(await told(remark('Good'))).toEqual({ staff: 'New remark on your report' });
    expect(await told(remark('Good'))).toEqual({});
    expect(await told(remark('Better'))).toEqual({ staff: 'New remark on your report' });
    expect((await list(staff))[0]).toMatchObject({ link: expect.stringMatching(/^\/reports\?date=\d{4}-\d\d-\d\d$/) });
    expect(await told(remark(null))).toEqual({});
  });

  it('tells the Owner and the deal’s owner about payments', async () => {
    const dealId = await deal(staff.user.id);
    let id = '';
    expect(
      await told(async () => ({ id } = await payments.record(staff, dealId, { title: 'Advance', amount: 125000, method: 'upi' } as never))),
    ).toEqual({ owner: 'Payment recorded' });
    expect((await list(owner))[0]).toMatchObject({ body: 'Acme · ₹1,25,000.00 · Advance', link: `/payments?payment=${id}` });
    expect(await told(() => payments.void(owner, id, 'Bounced'))).toEqual({ staff: 'Payment voided' });
    expect((await list(staff))[0].body).toContain('Bounced');
    // Someone else's record: both are told, other managers aren't.
    expect(
      await told(() => tenantDb.run(tenantIds[0], (tx) =>
        new PaymentsRepository().insertPayment(tx, {
          dealId, ruleId: null, cycleNo: null, title: 'Rest', amount: '10.00', method: 'cash',
          reference: null, paidOn: '2026-12-30', remarks: null, recordedBy: manager.user.id,
        } as never),
      )),
    ).toEqual({ owner: 'Payment recorded', staff: 'Payment recorded' });
  });

  it('follows a deal to its new owner, folding a bulk move into one each', async () => {
    const dealIds = [await deal(staff.user.id), await deal(staff.user.id)];
    for (const dealId of dealIds) {
      await as(manager, () => calendar.create(manager, { type: 'followup', title: 'Call', dealId, dueAt: inHours(20), assigneeId: staff.user.id }));
    }
    const move = (to: string) =>
      as(owner, () => tenantDb.run(tenantIds[0], (tx) => tx.update(crmDeals).set({ ownerId: to }).where(inArray(crmDeals.id, dealIds))));
    expect(await told(() => move(staff2.user.id))).toEqual({
      staff2: 'Follow-up given to you',
      staff: 'Follow-up given to someone else',
    });
    expect((await list(staff2))[0]).toMatchObject({ itemCount: 2, link: '/calendar', actorName: 'owner' });
    // One deal through the service: a single notice that opens the follow-up.
    await told(() => as(owner, () => assignment.setDealOwner(owner, dealIds[0], staff.user.id, true)));
    expect((await list(staff))[0]).toMatchObject({ itemCount: 1, link: expect.stringContaining('&event=') });
    // Switched off for the company: the trigger stays quiet too.
    await inbox.setSwitch(owner, 'followups.assigned', false);
    expect(await told(() => move(staff2.user.id))).toEqual({});
    await inbox.setSwitch(owner, 'followups.assigned', true);
  });

  it('returns a deleted member’s work to its creator and says so', async () => {
    const leaver = await person(tenantIds[0], 'leaver', 'staff');
    await db.insert(crmPipelineUsers).values({ tenantId: tenantIds[0], pipelineId, userId: leaver.user.id });
    const dealId = await deal(leaver.user.id);
    for (const title of ['One', 'Two']) {
      await calendar.create(manager, { type: 'task', title, deadline: inHours(9), assigneeId: leaver.user.id });
    }
    await calendar.create(manager2, { type: 'followup', title: 'Call', dealId, dueAt: inHours(9), assigneeId: leaver.user.id });
    expect(
      await told(() => as(owner, () => tenantDb.run(tenantIds[0], (tx) => tx.delete(users).where(eq(users.id, leaver.user.id))))),
    ).toEqual({ manager: 'Task back with you', manager2: 'Follow-up cancelled' });
    expect((await list(manager))[0].itemCount).toBe(2);
  });

  it('shows and changes only your own inbox', async () => {
    await told(() => calendar.create(manager, { type: 'task', title: 'Mine', deadline: inHours(5), assigneeId: staff.user.id }));
    const [item] = await list(staff);
    for (const other of [manager, owner, outsider]) {
      expect((await list(other)).some((row) => row.id === item.id)).toBe(false);
      await expect(inbox.markRead(other, item.id)).rejects.toMatchObject({ status: 404 });
      await expect(inbox.dismiss(other, item.id)).rejects.toMatchObject({ status: 404 });
    }
    await inbox.markManyRead(manager, { ids: [item.id] });
    expect(await inbox.list(staff, { page: 1, limit: 20, unreadOnly: true })).toMatchObject({ total: 1, unreadCount: 1 });
    await inbox.markRead(staff, item.id);
    expect(await inbox.list(staff, { page: 1, limit: 20, unreadOnly: true })).toEqual({ items: [], total: 0, unreadCount: 0 });
    expect(await inbox.list(staff, { page: 9, limit: 20 })).toMatchObject({ items: [], total: 1 });
  });

  it('stops an event the Owner switched off, for that company only', async () => {
    const task = () => calendar.create(manager, { type: 'task', title: 'Quiet', deadline: inHours(5), assigneeId: staff.user.id });
    await inbox.setSwitch(owner, 'tasks.assigned', false);
    expect((await inbox.switches(owner)).items.find((s) => s.key === 'tasks.assigned')?.enabled).toBe(false);
    expect((await inbox.switches(outsider)).items.every((s) => s.enabled)).toBe(true);
    expect(await told(task)).toEqual({});
    await inbox.setSwitch(owner, 'tasks.assigned', true);
    expect(await told(task)).toEqual({ staff: 'New task for you' });
  });
});
