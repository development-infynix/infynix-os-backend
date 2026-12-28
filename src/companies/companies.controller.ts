import { Can } from '@nestjs/authorization';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { CompaniesService } from './companies.service.js';
import { CompanyPolicy } from './company.policy.js';
import {
  CompanyIdsQuery,
  CreateCompanyDto,
  DeleteCompaniesDto,
  ImportCompaniesDto,
  ListCompaniesQuery,
  SimilarCompaniesQuery,
  UpdateCompanyDto,
} from './dto/companies.dto.js';

/** Companies: /api/v1/companies, guarded by the companies menu grant (Part 7). */
@Controller('companies')
export class CompaniesController {
  constructor(private readonly companies: CompaniesService) {}

  @Get()
  @Can(CompanyPolicy, 'use')
  list(@CurrentActor() actor: Actor, @Query() query: ListCompaniesQuery) {
    return this.companies.list(actor, query.page, query.pageSize, query.q, query.importId);
  }

  /** Every company id from one import. Declared before `:id`. */
  @Get('ids')
  @Can(CompanyPolicy, 'importOrAddDeals')
  async ids(@CurrentActor() actor: Actor, @Query() query: CompanyIdsQuery) {
    return { ids: await this.companies.idsForImport(actor, query.importId) };
  }

  /** One chunk of an import, at most 500 rows per request. */
  @Post('import')
  @Can(CompanyPolicy, 'importOrAddDeals')
  importChunk(@CurrentActor() actor: Actor, @Body() dto: ImportCompaniesDto) {
    return this.companies.importChunk(actor, dto);
  }

  /** Same-name companies for the form's warning. Declared before `:id`. */
  @Get('similar')
  @Can(CompanyPolicy, 'use')
  similar(@CurrentActor() actor: Actor, @Query() query: SimilarCompaniesQuery) {
    return this.companies.similar(actor, query.name, query.excludeId);
  }

  @Get(':id')
  @Can(CompanyPolicy, 'use')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.companies.get(actor, id);
  }

  @Post()
  @Can(CompanyPolicy, 'add')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateCompanyDto) {
    return this.companies.create(actor, dto);
  }

  @Patch(':id')
  @Can(CompanyPolicy, 'delete')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCompanyDto,
  ) {
    return this.companies.update(actor, id, dto);
  }

  @Delete()
  @Can(CompanyPolicy, 'deleteSelected')
  removeMany(@CurrentActor() actor: Actor, @Body() dto: DeleteCompaniesDto) {
    return this.companies.removeMany(actor, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can(CompanyPolicy, 'delete')
  async remove(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.companies.remove(actor, id);
  }
}
