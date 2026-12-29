import { Can } from '@nestjs/authorization';
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { CrmAssignmentService } from './crm-assignment.service.js';
import { CrmPolicy } from './crm.policy.js';
import {
  AccessListDto,
  AssignmentRuleDto,
  DealOwnerDto,
  DistributeDto,
  StatusSettingsDto,
  TransferDto,
  UnassignDto,
} from './dto/crm-assignment.dto.js';

/**
 * Deal assignment: /api/v1/crm (docs/pipeline-module.md Part 2). Reading needs
 * `use`; every change needs `manage` (Owner and managers, until permissions
 * come from System settings).
 */
@Controller('crm')
export class CrmAssignmentController {
  constructor(private readonly assignment: CrmAssignmentService) {}

  @Get('pipelines/:id/assignment')
  @Can(CrmPolicy, 'assign')
  overview(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.assignment.overview(actor, id);
  }

  /** Deal assign tab: the status toggles for assignees, and Stale days. */
  @Put('pipelines/:id/status-settings')
  @Can(CrmPolicy, 'assign')
  setStatusSettings(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StatusSettingsDto,
  ) {
    return this.assignment.setStatusSettings(actor, id, dto);
  }

  @Put('pipelines/:id/assignment-rule')
  @Can(CrmPolicy, 'assign')
  setRule(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignmentRuleDto) {
    return this.assignment.setRule(actor, id, dto);
  }

  @Post('pipelines/:id/assignments/share')
  @Can(CrmPolicy, 'assign')
  distribute(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DistributeDto) {
    return this.assignment.distribute(actor, id, dto);
  }

  @Post('pipelines/:id/assignments/unassign')
  @Can(CrmPolicy, 'assign')
  unassign(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UnassignDto) {
    return this.assignment.unassign(actor, id, dto);
  }

  @Post('pipelines/:id/assignments/transfer')
  @Can(CrmPolicy, 'assign')
  transfer(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferDto) {
    return this.assignment.transfer(actor, id, dto);
  }

  @Get('pipelines/:id/users')
  @Can(CrmPolicy, 'assign')
  accessList(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.assignment.accessList(actor, id);
  }

  @Put('pipelines/:id/users')
  @Can(CrmPolicy, 'assign')
  saveAccessList(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AccessListDto) {
    return this.assignment.saveAccessList(actor, id, dto);
  }

  @Patch('deals/:id/owner')
  @Can(CrmPolicy, 'assign')
  setDealOwner(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DealOwnerDto) {
    return this.assignment.setDealOwner(actor, id, dto.ownerId ?? null, dto.confirmFollowups === true);
  }
}
