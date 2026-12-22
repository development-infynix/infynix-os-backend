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
import { ClientPolicy } from './client.policy.js';
import { ClientImportsService } from './client-imports.service.js';
import {
  CreateClientImportDto,
  DeleteImportChunkQuery,
  ImportNameDto,
  SearchImportsQuery,
} from './dto/client-imports.dto.js';

/** Admin › Clients imports: /api/v1/client-imports, behind the clients grant. */
@Controller('client-imports')
export class ClientImportsController {
  constructor(private readonly imports: ClientImportsService) {}

  @Post()
  @Can(ClientPolicy, 'importOrAddDeals')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateClientImportDto) {
    return this.imports.create(actor, dto);
  }

  /** Summaries only: the rows payload is available on the detail route. */
  @Get()
  @Can(ClientPolicy, 'import')
  list(@CurrentActor() actor: Actor) {
    return this.imports.list(actor);
  }

  /** Searchable, paged imports. Declared before `:id` so "search" isn't read as an id. */
  @Get('search')
  @Can(ClientPolicy, 'importOrAddDeals')
  search(@CurrentActor() actor: Actor, @Query() query: SearchImportsQuery) {
    return this.imports.search(actor, query);
  }

  @Get(':id')
  @Can(ClientPolicy, 'import')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(actor, id);
  }

  @Patch(':id')
  @Can(ClientPolicy, 'renameImport')
  rename(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportNameDto,
  ) {
    return this.imports.rename(actor, id, dto);
  }

  @Delete(':id/clients')
  @Can(ClientPolicy, 'delete')
  deleteClientChunk(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DeleteImportChunkQuery,
  ) {
    return this.imports.deleteClientChunk(actor, id, query.limit);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can(ClientPolicy, 'delete')
  async remove(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.imports.remove(actor, id);
  }
}
