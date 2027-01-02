import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import { TenantPolicy } from '../tenancy/tenant.policy.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { ListNotificationsQuery, MarkReadDto, SetNotificationSwitchDto } from './dto/notifications.dto.js';
import { NotificationsPolicy } from './notifications.policy.js';
import { NotificationsService } from './notifications.service.js';

/** The bell's inbox, and Admin › Manage › Notifications (the Owner's switches). */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @Can(NotificationsPolicy, 'use')
  list(@CurrentActor() actor: Actor, @Query() query: ListNotificationsQuery) {
    return this.notifications.list(actor, query);
  }

  @Post('read')
  @HttpCode(204)
  @Can(NotificationsPolicy, 'use')
  markManyRead(@CurrentActor() actor: Actor, @Body() dto: MarkReadDto) {
    return this.notifications.markManyRead(actor, dto);
  }

  @Get('switches')
  @Can(TenantPolicy, 'administer')
  switches(@CurrentActor() actor: Actor) {
    return this.notifications.switches(actor);
  }

  @Patch('switches/:key')
  @Can(TenantPolicy, 'administer')
  setSwitch(@CurrentActor() actor: Actor, @Param('key') key: string, @Body() dto: SetNotificationSwitchDto) {
    return this.notifications.setSwitch(actor, key, dto.enabled);
  }

  @Patch(':id/read')
  @HttpCode(204)
  @Can(NotificationsPolicy, 'use')
  markRead(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.markRead(actor, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can(NotificationsPolicy, 'use')
  dismiss(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.dismiss(actor, id);
  }
}
