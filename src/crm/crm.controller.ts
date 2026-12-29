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
  Put,
  Query,
} from '@nestjs/common';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { CrmPolicy } from './crm.policy.js';
import { CrmService } from './crm.service.js';
import {
  AddDealsDto,
  BoardQuery,
  DealHistoryQuery,
  CreateDealDto,
  CreatePipelineDto,
  CreateStageDto,
  ListDealsQuery,
  MoveDealDto,
  ReorderStagesDto,
  StageDealsQuery,
  UpdateDealRemarksDto,
  UpdateDealStatusDto,
  UpdatePipelineDto,
  UpdateStageDto,
} from './dto/crm.dto.js';

/**
 * CRM: /api/v1/crm. Routes that shape the board need the `manage` grant
 * (owner or manager); working inside a pipeline only needs `use`.
 */
@Controller('crm')
export class CrmController {
  constructor(private readonly crm: CrmService) {}

  /* ── Pipelines ────────────────────────────────────────────────────────── */

  @Get('pipelines')
  @Can(CrmPolicy, 'use')
  listPipelines(@CurrentActor() actor: Actor) {
    return this.crm.listPipelines(actor);
  }

  /** People who can be given pipeline access: step 3 of the create-pipeline wizard. */
  @Get('pipelines/eligible-users')
  @Can(CrmPolicy, 'pipelines')
  eligibleUsers(@CurrentActor() actor: Actor) {
    return this.crm.eligibleUsers(actor);
  }

  @Post('pipelines')
  @Can(CrmPolicy, 'pipelines')
  createPipeline(@CurrentActor() actor: Actor, @Body() dto: CreatePipelineDto) {
    return this.crm.createPipeline(actor, dto);
  }

  @Get('pipelines/:id/delete-impact')
  @Can(CrmPolicy, 'pipelines')
  getDeleteImpact(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.crm.getDeleteImpact(actor, id);
  }

  @Get('pipelines/:id/board')
  @Can(CrmPolicy, 'use')
  board(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: BoardQuery,
  ) {
    return this.crm.board(actor, id, query.limit);
  }

  @Patch('pipelines/:id')
  @Can(CrmPolicy, 'pipelines')
  updatePipeline(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePipelineDto,
  ) {
    return this.crm.updatePipeline(actor, id, dto);
  }

  @Delete('pipelines/:id')
  @HttpCode(204)
  @Can(CrmPolicy, 'pipelines')
  async deletePipeline(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.crm.deletePipeline(actor, id);
  }

  /* ── Stages ───────────────────────────────────────────────────────────── */

  @Post('pipelines/:id/stages')
  @Can(CrmPolicy, 'stages')
  createStage(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStageDto,
  ) {
    return this.crm.createStage(actor, id, dto);
  }

  @Put('pipelines/:id/stages/order')
  @Can(CrmPolicy, 'stages')
  reorderStages(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderStagesDto,
  ) {
    return this.crm.reorderStages(actor, id, dto.stageIds);
  }

  /** The next page of one column: the board loads the first 100 cards, then these as you scroll. */
  @Get('stages/:id/deals')
  @Can(CrmPolicy, 'use')
  stageDeals(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: StageDealsQuery,
  ) {
    return this.crm.stageDeals(actor, id, query.offset, query.limit);
  }

  @Patch('stages/:id')
  @Can(CrmPolicy, 'stages')
  updateStage(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStageDto,
  ) {
    return this.crm.updateStage(actor, id, dto);
  }

  @Delete('stages/:id')
  @HttpCode(204)
  @Can(CrmPolicy, 'stages')
  async deleteStage(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.crm.deleteStage(actor, id);
  }

  /* ── Deals ────────────────────────────────────────────────────────────── */

  /** Search the pipeline by client name, email or phone. */
  @Get('deals')
  @Can(CrmPolicy, 'use')
  searchDeals(@CurrentActor() actor: Actor, @Query() query: ListDealsQuery) {
    return this.crm.searchDeals(actor, query.pipelineId, query.q ?? '', query.limit);
  }

  /** Bulk add existing clients (up to 100 per request) to one stage of a pipeline. */
  @Post('deals/bulk')
  @Can(CrmPolicy, 'add')
  addDeals(@CurrentActor() actor: Actor, @Body() dto: AddDealsDto) {
    return this.crm.addDeals(actor, dto);
  }

  @Get('deals/:id')
  @Can(CrmPolicy, 'use')
  getDeal(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.crm.getDeal(actor, id);
  }

  /**
   * Adds a deal to the pipeline: either an existing client by `clientId`, or
   * the add-client form's fields, which creates the client and the deal
   * together. `stageId` defaults to the first stage of the current pipeline.
   */
  @Post('deals')
  @Can(CrmPolicy, 'add')
  createDeal(@CurrentActor() actor: Actor, @Body() dto: CreateDealDto) {
    return this.crm.createDeal(actor, dto);
  }

  /** A deal's history, newest first, 50 per page; `?cursor=` is the previous page's nextCursor. */
  @Get('deals/:id/history')
  @Can(CrmPolicy, 'use')
  dealHistory(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DealHistoryQuery,
  ) {
    return this.crm.dealHistory(actor, id, query.cursor, query.filter);
  }

  /** Replaces the deal's remarks; the old text goes into its history. */
  @Patch('deals/:id/remarks')
  @Can(CrmPolicy, 'use')
  updateRemarks(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDealRemarksDto,
  ) {
    return this.crm.updateRemarks(actor, id, dto.remarks);
  }

  /** A status chosen by hand, or reopen (docs/crm-statuses.md). */
  @Patch('deals/:id/status')
  @Can(CrmPolicy, 'use')
  updateStatus(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDealStatusDto,
  ) {
    return this.crm.setStatus(actor, id, dto.status, dto.reason);
  }

  @Patch('deals/:id')
  @Can(CrmPolicy, 'use')
  moveDeal(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MoveDealDto,
  ) {
    return this.crm.moveDeal(actor, id, dto);
  }

  @Delete('deals/:id')
  @HttpCode(204)
  @Can(CrmPolicy, 'delete')
  async deleteDeal(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.crm.deleteDeal(actor, id);
  }
}
