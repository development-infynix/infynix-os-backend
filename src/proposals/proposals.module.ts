import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { MediaModule } from '../media/media.module.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { ProposalsController } from './proposals.controller.js';
import { ProposalsPolicy } from './proposals.policy.js';
import { ProposalsRepository } from './proposals.repository.js';
import { ProposalsService } from './proposals.service.js';

@Module({
  imports: [TenancyModule, AccessModule, MediaModule],
  controllers: [ProposalsController],
  providers: [ProposalsRepository, ProposalsService, ProposalsPolicy],
})
export class ProposalsModule {}
