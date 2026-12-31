import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantDb } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { NotificationsRepository, type NotificationsPage } from './notifications.repository.js';
import { AVAILABLE_SWITCHES, type AvailableSwitch } from './notifications.sql.js';

const isAvailable = (key: string): key is AvailableSwitch => (AVAILABLE_SWITCHES as readonly string[]).includes(key);

/** The signed-in person's inbox, and the Owner's company switches (docs/notification-plan.md). */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly notifications: NotificationsRepository,
  ) {}

  list(actor: Actor, query: { page: number; limit: number; unreadOnly?: boolean }): Promise<NotificationsPage> {
    return this.tenantDb.run(actor.tenant.id, (tx) =>
      this.notifications.page(tx, actor.user.id, query.page, query.limit, query.unreadOnly ?? false),
    );
  }

  async markRead(actor: Actor, id: string): Promise<void> {
    const found = await this.tenantDb.run(actor.tenant.id, (tx) => this.notifications.markRead(tx, actor.user.id, [id]));
    if (!found) throw new NotFoundException('Notification not found.');
  }

  /** Several at once: the given ids, or all. Ids that aren't theirs are ignored. */
  async markManyRead(actor: Actor, dto: { ids?: string[]; all?: boolean }): Promise<void> {
    if (Boolean(dto.ids) === Boolean(dto.all)) throw new BadRequestException('Send either ids or all.');
    await this.tenantDb.run(actor.tenant.id, (tx) => this.notifications.markRead(tx, actor.user.id, dto.ids ?? null));
  }

  async dismiss(actor: Actor, id: string): Promise<void> {
    const found = await this.tenantDb.run(actor.tenant.id, (tx) => this.notifications.dismiss(tx, actor.user.id, id));
    if (!found) throw new NotFoundException('Notification not found.');
  }

  /** Every switch that does something, in order; one never touched is on. */
  async switches(actor: Actor): Promise<{ items: { key: AvailableSwitch; enabled: boolean }[] }> {
    const saved = await this.tenantDb.run(actor.tenant.id, (tx) => this.notifications.switches(tx));
    const off = new Set(saved.filter((row) => !row.enabled).map((row) => row.key as string));
    return { items: AVAILABLE_SWITCHES.map((key) => ({ key, enabled: !off.has(key) })) };
  }

  async setSwitch(actor: Actor, key: string, enabled: boolean): Promise<{ key: AvailableSwitch; enabled: boolean }> {
    if (!isAvailable(key)) throw new BadRequestException('Unknown notification.');
    await this.tenantDb.run(actor.tenant.id, (tx) =>
      this.notifications.setSwitch(tx, actor.tenant.id, actor.user.id, key, enabled),
    );
    return { key, enabled };
  }
}
