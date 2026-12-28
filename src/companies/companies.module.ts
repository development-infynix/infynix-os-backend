import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesRepository } from './companies.repository.js';
import { CompaniesService } from './companies.service.js';
import { CompanyImportsController } from './company-imports.controller.js';
import { CompanyImportsRepository } from './company-imports.repository.js';
import { CompanyImportsService } from './company-imports.service.js';
import { CompanyPolicy } from './company.policy.js';

@Module({
  imports: [TenancyModule, AccessModule],
  controllers: [CompaniesController, CompanyImportsController],
  providers: [CompaniesRepository, CompaniesService, CompanyPolicy, CompanyImportsRepository, CompanyImportsService],
  // The CRM creates companies in the same transaction as an opportunity.
  exports: [CompaniesRepository, CompaniesService],
})
export class CompaniesModule {}
