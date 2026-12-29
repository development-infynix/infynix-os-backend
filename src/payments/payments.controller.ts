import { Can } from '@nestjs/authorization';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import {
  FilterSearchQuery,
  ListPaymentsQuery,
  DealPaymentsQuery,
  ListRulesQuery,
  RuleHistoryQuery,
  RecordPaymentDto,
  SavePaymentRuleDto,
  VoidPaymentDto,
} from './dto/payments.dto.js';
import { PaymentPolicy } from './payment.policy.js';
import { PaymentsService } from './payments.service.js';

/**
 * Payments (docs/payments-plan.md): a pipeline's payment rule under
 * /crm/pipelines/:id/payment-rule, a deal's payments under
 * /crm/deals/:id/payments, and the ledger under /payments.
 */
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('crm/pipelines/:id/payment-rule')
  @Can(PaymentPolicy, 'pipeline')
  async rule(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { rule: await this.payments.pipelineRule(actor, id) };
  }

  @Put('crm/pipelines/:id/payment-rule')
  @Can(PaymentPolicy, 'rules')
  saveRule(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SavePaymentRuleDto,
  ) {
    return this.payments.saveRule(actor, id, dto);
  }

  @Get('crm/pipelines/:id/payment-rule/history')
  @Can(PaymentPolicy, 'rules')
  ruleHistory(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RuleHistoryQuery,
  ) {
    return this.payments.ruleHistory(actor, id, query.cursor);
  }

  /** One rule's history, for the rule details drawer on Payments › Rules. */
  @Get('payments/rules/:ruleId/history')
  @Can(PaymentPolicy, 'use')
  ruleHistoryFor(
    @CurrentActor() actor: Actor,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Query() query: RuleHistoryQuery,
  ) {
    return this.payments.ruleHistoryFor(actor, ruleId, query.cursor);
  }

  /** Every payment under a rule, as a CSV download (Payment actions › History). */
  @Get('payments/rules/:ruleId/payments.csv')
  @Can(PaymentPolicy, 'rules')
  async rulePaymentsCsv(
    @CurrentActor() actor: Actor,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { filename, csv } = await this.payments.rulePaymentsCsv(actor, ruleId);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    reply.header('Cache-Control', 'no-store');
    return csv;
  }

  @Delete('crm/pipelines/:id/payment-rule')
  @HttpCode(204)
  @Can(PaymentPolicy, 'rules')
  archiveRule(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.archiveRule(actor, id);
  }

  @Get('crm/deals/:id/payments')
  @Can(PaymentPolicy, 'pipeline')
  dealPayments(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DealPaymentsQuery,
  ) {
    return this.payments.dealPayments(actor, id, query.cyclePage);
  }

  @Post('crm/deals/:id/payments')
  @Can(PaymentPolicy, 'record')
  record(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordPaymentDto,
  ) {
    return this.payments.record(actor, id, dto);
  }

  @Get('payments')
  @Can(PaymentPolicy, 'use')
  list(@CurrentActor() actor: Actor, @Query() query: ListPaymentsQuery) {
    return this.payments.list(actor, query);
  }

  /** Declared before `payments/:id`. */
  @Get('payments/rules')
  @Can(PaymentPolicy, 'use')
  async rules(@CurrentActor() actor: Actor, @Query() query: ListRulesQuery) {
    return { items: await this.payments.listRules(actor, query.status) };
  }

  @Get('payments/recorders')
  @Can(PaymentPolicy, 'use')
  async recorders(@CurrentActor() actor: Actor, @Query() query: FilterSearchQuery) {
    return { items: await this.payments.recorders(actor, query.q) };
  }

  /** Pipelines for the ledger's filter (the Payments menu may not include the Pipeline menu). */
  @Get('payments/pipelines')
  @Can(PaymentPolicy, 'use')
  async pipelines(@CurrentActor() actor: Actor, @Query() query: FilterSearchQuery) {
    return { items: await this.payments.pipelines(actor, query.q) };
  }

  @Get('payments/:id')
  @Can(PaymentPolicy, 'use')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(actor, id);
  }

  @Post('payments/:id/void')
  @HttpCode(204)
  @Can(PaymentPolicy, 'void')
  void(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VoidPaymentDto,
  ) {
    return this.payments.void(actor, id, dto.reason);
  }
}
