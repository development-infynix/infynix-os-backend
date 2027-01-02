import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsPolicy } from './notifications.policy.js';
import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  imports: [TenancyModule],
  controllers: [NotificationsController],
  providers: [NotificationsRepository, NotificationsService, NotificationsPolicy],
})
export class NotificationsModule {}
