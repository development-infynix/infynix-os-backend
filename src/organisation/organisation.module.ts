import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { OrganisationController } from './organisation.controller.js';
import { OrganisationRepository } from './organisation.repository.js';
import { OrganisationService } from './organisation.service.js';

@Module({
  imports: [TenancyModule],
  controllers: [OrganisationController],
  providers: [OrganisationRepository, OrganisationService],
})
export class OrganisationModule {}
