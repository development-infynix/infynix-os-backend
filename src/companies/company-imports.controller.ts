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
import { CompanyPolicy } from './company.policy.js';
import { CompanyImportsService } from './company-imports.service.js';
import {
  CreateCompanyImportDto,
  DeleteImportChunkQuery,
  ImportNameDto,
  SearchImportsQuery,
} from './dto/company-imports.dto.js';

/** Companies › Imports: /api/v1/company-imports, behind the companies grant. */
@Controller('company-imports')
export class CompanyImportsController {
  constructor(private readonly imports: CompanyImportsService) {}

  @Post()
  @Can(CompanyPolicy, 'importOrAddDeals')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateCompanyImportDto) {
    return this.imports.create(actor, dto);
  }

  /** Summaries only: the rows payload is available on the detail route. */
  @Get()
  @Can(CompanyPolicy, 'import')
  list(@CurrentActor() actor: Actor) {
    return this.imports.list(actor);
  }

  /** Searchable, paged imports. Declared before `:id` so "search" isn't read as an id. */
  @Get('search')
  @Can(CompanyPolicy, 'importOrAddDeals')
  search(@CurrentActor() actor: Actor, @Query() query: SearchImportsQuery) {
    return this.imports.search(actor, query);
  }

  @Get(':id')
  @Can(CompanyPolicy, 'import')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(actor, id);
  }

  @Patch(':id')
  @Can(CompanyPolicy, 'renameImport')
  rename(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportNameDto,
  ) {
    return this.imports.rename(actor, id, dto);
  }

  @Delete(':id/companies')
  @Can(CompanyPolicy, 'delete')
  deleteCompanyChunk(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DeleteImportChunkQuery,
  ) {
    return this.imports.deleteCompanyChunk(actor, id, query.limit);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can(CompanyPolicy, 'delete')
  async remove(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.imports.remove(actor, id);
  }
}
