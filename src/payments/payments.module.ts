import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { CrmModule } from '../crm/crm.module.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { PaymentPolicy } from './payment.policy.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsRepository } from './payments.repository.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [TenancyModule, AccessModule, CrmModule],
  controllers: [PaymentsController],
  providers: [PaymentsRepository, PaymentsService, PaymentPolicy],
})
export class PaymentsModule {}
