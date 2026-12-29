import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { assertContact, normalizeContact } from '../clients/clients.service.js';
import { ClientsRepository, type Client } from '../clients/clients.repository.js';
import { CompaniesRepository, type Company } from '../companies/companies.repository.js';
import { CRM_CLOSED_STATUSES, type CrmDealStatus, type CrmDealStatusChoice, type CrmPipelineKind } from '../db/schema.js';
import { isForeignKeyViolation, isUniqueViolation } from '../db/errors.js';
import { TenantDb, type TenantTx } from '../db/tenant-db.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import {
  type CrmDealCard,
  type CrmEligibleUser,
  type CrmPipeline,
  type CrmStage,
  type DealScope,
  CrmRepository,
  type CrmDealExtras,
  type CrmDealLog,
} from './crm.repository.js';
import type {
  AddDealsDto,
  DealHistoryFilter,
  CreateDealDto,
  CreatePipelineDto,
  CreateStageDto,
  MoveDealDto,
  UpdatePipelineDto,
  UpdateStageDto,
} from './dto/crm.dto.js';

const DEFAULT_PIPELINE_NAME = 'Sales';

/** The board a company gets the first time it opens the CRM. */
const DEFAULT_STAGES = [
  'Lead In',
  'Qualified',
  'Proposal',
  'Negotiation',
  'Won',
  'Lost',
];

const PIPELINE_NAME_IN_USE = 'A pipeline with that name already exists';
const STAGE_NAME_IN_USE = 'A stage with that name already exists in this pipeline';
const CLIENT_ALREADY_IN_PIPELINE = 'This client is already in this pipeline';
const COMPANY_ALREADY_IN_PIPELINE = 'This company is already in this pipeline';
const alreadyInPipeline = (kind: CrmPipelineKind) =>
  kind === 'company' ? COMPANY_ALREADY_IN_PIPELINE : CLIENT_ALREADY_IN_PIPELINE;

/** A client sent to a Companies pipeline, or a company to a Clients pipeline (Part 7). */
const kindMismatch = (kind: CrmPipelineKind) =>
  new BadRequestException({
    errorCode: 'pipeline_kind_mismatch',
    message:
      kind === 'company'
        ? 'This pipeline is for companies: add a company here.'
        : 'This pipeline is for clients: add a client here.',
  });
const NOT_ELIGIBLE = 'Only people with Pipeline access can be added to a pipeline';

export interface StageResponse {
  id: string;
  name: string;
  position: number;
}

export interface PipelineResponse {
  id: string;
  name: string;
  kind: CrmPipelineKind;
  position: number;
  stages: StageResponse[];
}

const toStageResponse = (stage: CrmStage): StageResponse => ({
  id: stage.id,
  name: stage.name,
  position: stage.position,
});

const toPipelineResponse = (
  pipeline: CrmPipeline,
  stages: CrmStage[],
): PipelineResponse => ({
  id: pipeline.id,
  name: pipeline.name,
  kind: pipeline.kind,
  position: pipeline.position,
  stages: stages.map(toStageResponse),
});

/**
 * CRM: pipelines, stages and deals inside the actor's own company (all
 * through TenantDb). A deal is one client's participation in one pipeline:
 * the "CRM id" points at the client, which stays the source of truth for
 * name, email, phone and custom details.
 */
/** History entries per page (docs/pipeline-module.md Part 5 H12). */
const HISTORY_PAGE = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A history cursor is `<createdAt ISO>|<id>`; anything else is a bad request. */
function decodeHistoryCursor(cursor: string | undefined): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  const [createdAt, id] = cursor.split('|');
  if (!createdAt || !id || !UUID.test(id) || Number.isNaN(Date.parse(createdAt))) {
    throw new BadRequestException('That history page link is not valid.');
  }
  return { createdAt, id };
}

@Injectable()
export class CrmService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly crm: CrmRepository,
    private readonly clients: ClientsRepository,
    private readonly companies: CompaniesRepository,
  ) {}

  /* ── Pipelines ────────────────────────────────────────────────────────── */

  /**
   * The pipelines this person may see, with their stages. Seeds the default
   * Sales board the first time the company opens the CRM: decided on the
   * company's pipelines, not this person's, so someone on no pipeline never
   * causes a second Sales board.
   */
  async listPipelines(actor: Actor): Promise<PipelineResponse[]> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const userId = this.memberId(actor);
      // One query in the usual case. Only an empty answer needs the count: the
      // company may have none yet (seed the default board), or this person may
      // just not be on any (don't seed a second one).
      const pipelines = await this.crm.pipelineSummaries(tx, userId);
      if (pipelines.length || (await this.crm.countPipelines(tx)) > 0) return pipelines;
      await this.seedDefaultPipeline(tx, actor.tenant.id);
      return this.crm.pipelineSummaries(tx, userId);
    });
  }

  async createPipeline(
    actor: Actor,
    dto: CreatePipelineDto,
  ): Promise<PipelineResponse> {
    const names = this.stageNames(dto.stages);
    const userIds = [...new Set(dto.userIds ?? [])];
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        if (userIds.length) {
          const eligible = new Set(
            (await this.crm.listCrmEligibleUsers(tx)).map((user) => user.id),
          );
          if (userIds.some((id) => !eligible.has(id))) {
            throw new BadRequestException(NOT_ELIGIBLE);
          }
        }
        const position = await this.crm.nextPipelinePosition(tx);
        const pipeline = await this.crm.createPipeline(tx, {
          tenantId: actor.tenant.id,
          name: dto.name,
          kind: dto.kind ?? 'client',
          position,
          createdBy: actor.user.id,
        });
        // Whoever creates a pipeline is on it (so they can see it and own its deals),
        // except the Owner, who sees every pipeline and never owns deals.
        const members =
          actor.user.role === 'owner' ? userIds : [...new Set([...userIds, actor.user.id])];
        await this.crm.addPipelineUsers(
          tx,
          members.map((userId) => ({
            tenantId: actor.tenant.id,
            pipelineId: pipeline.id,
            userId,
            grantedBy: actor.user.id,
          })),
        );
        const stages = await this.crm.createStages(
          tx,
          names.map((name, index) => ({
            tenantId: actor.tenant.id,
            pipelineId: pipeline.id,
            name,
            position: index,
          })),
        );
        return toPipelineResponse(pipeline, stages);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(PIPELINE_NAME_IN_USE);
      throw error;
    }
  }

  /** People who can be given access to a pipeline (step 3 of the wizard). */
  eligibleUsers(actor: Actor): Promise<CrmEligibleUser[]> {
    return this.tenantDb.run(actor.tenant.id, (tx) => this.crm.listCrmEligibleUsers(tx));
  }

  async updatePipeline(
    actor: Actor,
    id: string,
    dto: UpdatePipelineDto,
  ): Promise<PipelineResponse> {
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const pipeline = await this.findPipelineOrFail(tx, actor, id);
        // The kind is fixed once there are deals (the database refuses it too).
        if (
          dto.kind !== undefined &&
          dto.kind !== pipeline.kind &&
          (await this.crm.countDealsInPipeline(tx, id)) > 0
        ) {
          throw new ConflictException({
            errorCode: 'pipeline_has_deals',
            message: 'This pipeline already has deals, so its type can’t change.',
          });
        }
        const updated =
          dto.name === undefined && dto.position === undefined && dto.kind === undefined
            ? pipeline
            : ((await this.crm.updatePipeline(tx, id, dto)) ?? pipeline);
        const stages = await this.crm.findPipelineStages(tx, id);
        return toPipelineResponse(updated, stages);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(PIPELINE_NAME_IN_USE);
      throw error;
    }
  }

  /** What the delete confirmation shows: stages and deals that will go. */
  getDeleteImpact(actor: Actor, id: string) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.findPipelineOrFail(tx, actor, id);
      const [dealCount, stageCount] = await Promise.all([
        this.crm.countDealsInPipeline(tx, id),
        this.crm.countStagesInPipeline(tx, id),
      ]);
      return { dealCount, stageCount };
    });
  }

  /**
   * Deletes the pipeline with its deals, stages and access list.
   * Clients are never touched. Deals go first because their FKs are RESTRICT.
   */
  async deletePipeline(actor: Actor, id: string): Promise<void> {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.findPipelineOrFail(tx, actor, id);
      await this.crm.removeDealsForPipeline(tx, id);
      await this.crm.removePipeline(tx, id);
    });
  }

  /* ── Stages ───────────────────────────────────────────────────────────── */

  async createStage(
    actor: Actor,
    pipelineId: string,
    dto: CreateStageDto,
  ): Promise<StageResponse> {
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        await this.findPipelineOrFail(tx, actor, pipelineId);
        const position = await this.crm.nextStagePosition(tx, pipelineId);
        const stage = await this.crm.createStage(tx, {
          tenantId: actor.tenant.id,
          pipelineId,
          name: dto.name,
          position,
        });
        return toStageResponse(stage);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(STAGE_NAME_IN_USE);
      throw error;
    }
  }

  async updateStage(
    actor: Actor,
    id: string,
    dto: UpdateStageDto,
  ): Promise<StageResponse> {
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const stage = await this.findStageOrFail(tx, actor, id);
        const updated =
          dto.name === undefined && dto.position === undefined
            ? stage
            : ((await this.crm.updateStage(tx, id, dto)) ?? stage);
        return toStageResponse(updated);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(STAGE_NAME_IN_USE);
      throw error;
    }
  }

  /** Replaces the left-to-right order; `stageIds` must list every stage once. */
  async reorderStages(
    actor: Actor,
    pipelineId: string,
    stageIds: string[],
  ): Promise<StageResponse[]> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.findPipelineOrFail(tx, actor, pipelineId);
      // Validation and all the writes happen in one statement: a loop of one
      // UPDATE per stage would add a round trip per stage.
      const rows = await this.crm.reorderStages(tx, pipelineId, stageIds);
      if (!rows.length || rows[0].invalid) {
        throw new BadRequestException(
          'Provide every stage of the pipeline exactly once',
        );
      }
      return rows.map(({ id, name, position }) => ({ id, name, position }));
    });
  }

  async deleteStage(actor: Actor, id: string): Promise<void> {
    const notEmpty = () => new ConflictException('Move or delete this stage’s deals before deleting it');
    try {
      await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const stage = await this.findStageOrFail(tx, actor, id);
        // Queue behind moves, transfers and bulk adds in this pipeline, so a
        // deal can't land in the stage between the count and the delete.
        await this.crm.lockPipeline(tx, stage.pipelineId);
        if ((await this.crm.countDealsInStage(tx, id)) > 0) throw notEmpty();
        await this.crm.removeStage(tx, id);
      });
    } catch (error) {
      // A deal that arrived without taking the lock: the stage is still in use.
      if (isForeignKeyViolation(error)) throw notEmpty();
      throw error;
    }
  }


  /* ── Deals and board ──────────────────────────────────────────────────── */

  /**
   * The board: stages in order, the newest cards of each (up to `limit`) and
   * each stage's true total.
   */
  async board(actor: Actor, pipelineId: string, limit: number) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const pipeline = await this.findPipelineOrFail(tx, actor, pipelineId);
      const { stages, columns, totals } = await this.crm.boardColumns(
        tx,
        pipelineId,
        limit,
        this.dealScope(actor),
      );
      return {
        pipeline: toPipelineResponse(pipeline, stages),
        stages: stages.map(toStageResponse),
        columns,
        totals,
      };
    });
  }

  /**
   * A slice of one column in board order, with the column's current total.
   * Offsets drift if someone else moves cards meanwhile; the board drops
   * duplicates, and its next refetch fills any gap.
   */
  async stageDeals(actor: Actor, stageId: string, offset: number, limit: number) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.findStageOrFail(tx, actor, stageId);
      const scope = this.dealScope(actor);
      const [items, total] = await Promise.all([
        this.crm.dealCardsForStage(tx, stageId, limit, offset, scope),
        this.crm.countDealsInStage(tx, stageId, scope),
      ]);
      return { items, total };
    });
  }

  /** The deal drawer: the card plus remarks and where it was copied from. */
  async getDeal(actor: Actor, id: string): Promise<CrmDealCard & CrmDealExtras> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const card = await this.crm.dealCard(tx, id);
      if (!card || !(await this.canSeeDeal(tx, actor, card))) {
        throw new NotFoundException('Deal not found');
      }
      const extras = await this.crm.dealExtras(tx, id);
      return { ...card, remarks: extras?.remarks ?? null, copiedFrom: extras?.copiedFrom ?? null };
    });
  }

  /** Anyone who can see the deal may change its remarks (docs/pipeline-module.md Part 5 H4). */
  async updateRemarks(actor: Actor, id: string, remarks: string | null): Promise<{ remarks: string | null }> {
    const value = remarks?.trim() ? remarks.trim() : null;
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const deal = await this.crm.findDeal(tx, id);
      if (!deal || !(await this.canSeeDeal(tx, actor, deal))) {
        throw new NotFoundException('Deal not found');
      }
      if (!(await this.crm.setRemarks(tx, id, value))) throw new NotFoundException('Deal not found');
      return { remarks: value };
    });
  }

  /**
   * A status chosen by hand (docs/crm-statuses.md): anyone
   * who can see the deal, if the pipeline's toggle for it is on (the Owner
   * always). Not while a follow-up is open (Q11). A closed deal can only be
   * reopened (→ Reopened). Lost and Disqualified need a reason.
   */
  async setStatus(
    actor: Actor,
    id: string,
    choice: CrmDealStatusChoice,
    reasonInput: string | undefined,
  ): Promise<{ status: CrmDealStatus; statusReason: string | null }> {
    const reason = reasonInput?.trim() ? reasonInput.trim() : null;
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const deal = await this.crm.statusContext(tx, id, this.memberId(actor));
      if (!deal || !deal.member || !this.inScope(actor, deal)) throw new NotFoundException('Deal not found');
      const closed = CRM_CLOSED_STATUSES.includes(deal.status);
      if (closed !== (choice === 'reopen')) {
        throw new BadRequestException(
          closed ? 'This deal is closed. Reopen it first.' : 'Only a won, lost or disqualified deal can be reopened.',
        );
      }
      const to: CrmDealStatus = choice === 'reopen' ? 'reopened' : choice;
      if (to === deal.status) throw new BadRequestException('The deal already has this status.');
      if (to === 'qualified' && deal.kind !== 'company') {
        throw new BadRequestException({ errorCode: 'status_not_for_kind', message: 'Qualified is for opportunities only.' });
      }
      if (deal.hasFollowup) {
        throw new ConflictException({
          errorCode: 'followup_open',
          message: 'This deal has a follow-up. Its status changes once the follow-up is approved or cancelled.',
        });
      }
      if (actor.user.role !== 'owner' && deal.permissions[choice] === false) {
        throw new ForbiddenException({
          errorCode: 'status_not_allowed',
          message: "This pipeline doesn't let you choose this status. Ask the owner.",
        });
      }
      const needsReason = to === 'lost' || to === 'disqualified';
      if (needsReason && !reason) throw new BadRequestException('Say why.');
      if (!needsReason && to !== 'reopened' && reason) throw new BadRequestException('This status takes no reason.');
      if (!(await this.crm.setStatus(tx, id, deal.status, to, reason, actor.user.id))) {
        throw new ConflictException('The deal changed meanwhile. Reload and try again.');
      }
      return { status: to, statusReason: reason };
    });
  }

  /** A deal's history, newest first, 50 at a time (H12); visible to anyone who can see the deal (H4). */
  async dealHistory(
    actor: Actor,
    id: string,
    cursor: string | undefined,
    filter?: DealHistoryFilter,
  ): Promise<{ items: CrmDealLog[]; nextCursor: string | null }> {
    const before = decodeHistoryCursor(cursor);
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const deal = await this.crm.findDeal(tx, id);
      if (!deal || !(await this.canSeeDeal(tx, actor, deal))) {
        throw new NotFoundException('Deal not found');
      }
      // The first page catches up on follow-ups the clock has failed (F4).
      if (!before) await this.crm.failOverdueFollowups(tx, id);
      const rows = await this.crm.dealHistory(tx, id, HISTORY_PAGE + 1, before, filter);
      const items = rows.slice(0, HISTORY_PAGE);
      const last = items[items.length - 1];
      return {
        items,
        nextCursor: rows.length > HISTORY_PAGE && last ? `${last.createdAt}|${last.id}` : null,
      };
    });
  }

  /** Search the current pipeline by client name, email or phone. */
  async searchDeals(actor: Actor, pipelineId: string, q: string, limit: number) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      await this.findPipelineOrFail(tx, actor, pipelineId);
      const term = q.trim();
      if (!term) return { items: [] };
      return {
        items: await this.crm.searchDeals(tx, pipelineId, term, limit, this.dealScope(actor)),
      };
    });
  }

  /**
   * Creates the CRM record for the pipeline. With `clientId` it attaches an
   * existing client; otherwise it creates the client from the add-client form
   * in the same transaction, so a failure leaves neither behind. If the form's
   * email or phone already belongs to a client, that client is used instead
   * (`existingClient: true`), so the directory never gets a second copy.
   * A Companies pipeline does the same with a company (`companyId`, or the
   * form's name, website, email and phone): an opportunity (Part 7).
   */
  async createDeal(
    actor: Actor,
    dto: CreateDealDto,
  ): Promise<CrmDealCard & { existingClient: boolean }> {
    let kind: CrmPipelineKind = 'client';
    try {
      return await this.tenantDb.run(actor.tenant.id, async (tx) => {
        const pipeline = await this.findPipelineOrFail(tx, actor, dto.pipelineId);
        const stages = await this.crm.findPipelineStages(tx, pipeline.id);
        const stage = dto.stageId
          ? stages.find((item) => item.id === dto.stageId)
          : stages[0];
        if (!stage) {
          throw new BadRequestException('Stage does not belong to this pipeline');
        }

        kind = pipeline.kind;
        const { subject, existing: existingSubject } =
          pipeline.kind === 'company'
            ? await this.resolveCompany(tx, actor, dto)
            : await this.resolveClient(tx, actor, dto);
        const existing = await this.crm.findDealBySubject(tx, pipeline.id, pipeline.kind, subject.id);
        if (existing) {
          throw new ConflictException(
            existingSubject
              ? `${subject.name} is already a ${pipeline.kind}, and already in this pipeline`
              : alreadyInPipeline(pipeline.kind),
          );
        }

        // The same statement as the bulk add, so the pipeline's rule picks the owner here too.
        const added = await this.crm.addExistingSubjects(tx, {
          tenantId: actor.tenant.id,
          pipelineId: pipeline.id,
          stageId: stage.id,
          kind: pipeline.kind,
          subjectIds: [subject.id],
          createdBy: actor.user.id,
          origin: 'form',
          // A deal typed in by hand goes on top of its stage, where it's seen.
          atTop: true,
        });
        if (!added.added) throw new ConflictException(alreadyInPipeline(pipeline.kind));
        const card = await this.crm.dealCardForSubject(tx, pipeline.id, pipeline.kind, subject.id);
        if (!card) throw new ConflictException('Unable to create the deal');
        // `existingClient` keeps its name for the clients form; it means "already on file".
        return { ...card, existingClient: existingSubject };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(alreadyInPipeline(kind));
      }
      throw error;
    }
  }

  /**
   * Bulk add from the Clients page: existing clients become deals at the end
   * of one stage (the first by default), in a single insert. Clients already
   * in the pipeline, and ids that aren't clients of this company, are skipped
   * and counted rather than failing the batch.
   */
  async addDeals(actor: Actor, dto: AddDealsDto) {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const pipeline = await this.findPipelineOrFail(tx, actor, dto.pipelineId);
      const ids = pipeline.kind === 'company' ? dto.companyIds : dto.clientIds;
      if (!ids) throw kindMismatch(pipeline.kind);
      const requested = [...new Set(ids)];
      // One statement: stage check, existing and already-in-pipeline filters, and the insert.
      const result = await this.crm.addExistingSubjects(tx, {
        tenantId: actor.tenant.id,
        pipelineId: pipeline.id,
        stageId: dto.stageId,
        kind: pipeline.kind,
        subjectIds: requested,
        createdBy: actor.user.id,
        origin: dto.origin ?? (pipeline.kind === 'company' ? 'companies' : 'clients'),
      });
      if (!result.stageFound) throw new BadRequestException('Stage does not belong to this pipeline');
      return {
        added: result.added,
        // Includes any that got a deal between the check and the insert.
        alreadyInPipeline: result.found - result.added,
        notFound: requested.length - result.found,
      };
    });
  }

  /** Moves a deal to another stage of its own pipeline (position defaults to the end). */
  async moveDeal(
    actor: Actor,
    id: string,
    dto: MoveDealDto,
  ): Promise<CrmDealCard> {
    return this.tenantDb.run(actor.tenant.id, async (tx) => {
      const found = await this.crm.findDeal(tx, id);
      if (!found || !(await this.canSeeDeal(tx, actor, found))) {
        throw new NotFoundException('Deal not found');
      }
      // Moves in one pipeline queue up here. Without the lock, two quick moves
      // in the same stage both read the old order and the second one writes
      // over the first. Re-read the deal once we hold it: a move that ran
      // while we waited may have changed its stage, or deleted it.
      await this.crm.lockPipeline(tx, found.pipelineId);
      const deal = await this.crm.findDeal(tx, id);
      // Gone, or given to someone else while we waited.
      if (!deal || !this.inScope(actor, deal)) throw new NotFoundException('Deal not found');
      const stage = await this.crm.findStage(tx, dto.stageId);
      if (!stage || stage.pipelineId !== deal.pipelineId) {
        throw new BadRequestException('Stage does not belong to this pipeline');
      }
      const sourceStageId = deal.stageId;
      // Re-index both stages so positions stay unique and match the board,
      // instead of leaving several cards on the same position.
      const target = (await this.crm.dealIdsInStage(tx, stage.id)).filter(
        (row) => row.id !== id,
      );
      const targetIds = target.map((row) => row.id);
      targetIds.splice(this.dropIndex(actor, target, dto.position), 0, id);
      await this.crm.placeDeals(tx, stage.id, targetIds);
      if (sourceStageId !== stage.id) {
        const source = await this.crm.dealIdsInStage(tx, sourceStageId);
        await this.crm.placeDeals(tx, sourceStageId, source.map((row) => row.id));
      }
      const card = await this.crm.dealCard(tx, id);
      if (!card) throw new NotFoundException('Deal not found');
      return card;
    });
  }

  /** Removes the deal from the pipeline; the client stays in the directory. */
  async deleteDeal(actor: Actor, id: string): Promise<void> {
    await this.tenantDb.run(actor.tenant.id, async (tx) => {
      const deal = await this.crm.findDeal(tx, id);
      if (!deal || !(await this.canSeeDeal(tx, actor, deal))) {
        throw new NotFoundException('Deal not found');
      }
      await this.crm.removeDeal(tx, id);
    });
  }

  /* ── Helpers ──────────────────────────────────────────────────────────── */

  /** The deal's client, and whether it was already in the directory (not created now). */
  private async resolveClient(
    tx: TenantTx,
    actor: Actor,
    dto: CreateDealDto,
  ): Promise<{ subject: Client; existing: boolean }> {
    if (dto.companyId || dto.website || dto.contactName) throw kindMismatch('client');
    if (dto.clientId) {
      const client = await this.clients.find(tx, dto.clientId);
      if (!client) throw new NotFoundException('Client not found');
      return { subject: client, existing: true };
    }

    if (!dto.name) {
      throw new BadRequestException('Provide a client or a client name');
    }
    const email = normalizeContact(dto.email);
    const phone = normalizeContact(dto.phone);
    assertContact(email, phone);
    // Already in the directory (same email or phone): the deal is for that
    // client, not a second copy of them.
    const duplicate = await this.clients.findDuplicate(tx, actor.tenant.id, { email, phone });
    if (duplicate) {
      const existing = await this.clients.find(tx, duplicate.id);
      if (existing) return { subject: existing, existing: true };
    }
    const client = await this.clients.create(tx, {
      tenantId: actor.tenant.id,
      name: dto.name,
      email,
      phone,
      customDetails: { ...dto.customDetails },
    });
    return { subject: client, existing: false };
  }

  /**
   * An opportunity's company, and whether it was already on file. A company
   * with the form's website domain, email or phone is used instead of a copy.
   */
  private async resolveCompany(
    tx: TenantTx,
    actor: Actor,
    dto: CreateDealDto,
  ): Promise<{ subject: Company; existing: boolean }> {
    if (dto.clientId) throw kindMismatch('company');
    if (dto.companyId) {
      const company = await this.companies.find(tx, dto.companyId);
      if (!company) throw new NotFoundException('Company not found');
      return { subject: company, existing: true };
    }
    if (!dto.name) throw new BadRequestException('Provide a company or a company name');
    const data = {
      website: normalizeContact(dto.website),
      email: normalizeContact(dto.email),
      phone: normalizeContact(dto.phone),
    };
    const duplicate = await this.companies.findDuplicate(tx, actor.tenant.id, data);
    if (duplicate) {
      const existing = await this.companies.find(tx, duplicate.id);
      if (existing) return { subject: existing, existing: true };
    }
    // Checked after the duplicate lookup: picking a company already on file needs no contact.
    if (!dto.contactName) throw new BadRequestException('Enter the contact person');
    const company = await this.companies.create(tx, {
      tenantId: actor.tenant.id,
      name: dto.name,
      contactName: dto.contactName,
      ...data,
      customDetails: { ...dto.customDetails },
      createdBy: actor.user.id,
    });
    return { subject: company, existing: false };
  }

  private async seedDefaultPipeline(
    tx: TenantTx,
    tenantId: string,
  ): Promise<void> {
    const pipeline = await this.crm.createPipelineIfAbsent(tx, {
      tenantId,
      name: DEFAULT_PIPELINE_NAME,
      position: 0,
    });
    if (!pipeline) return;
    await this.crm.createStages(
      tx,
      DEFAULT_STAGES.map((name, position) => ({
        tenantId,
        pipelineId: pipeline.id,
        name,
        position,
      })),
    );
    // Same rule as the access backfill: everyone who can use the CRM today.
    const eligible = await this.crm.listCrmEligibleUsers(tx);
    await this.crm.addPipelineUsers(
      tx,
      eligible.map((user) => ({
        tenantId,
        pipelineId: pipeline.id,
        userId: user.id,
        grantedBy: null,
      })),
    );
  }

  private stageNames(input?: string[]): string[] {
    const names = (input ?? DEFAULT_STAGES).map((name) => name.trim());
    if (names.some((name) => !name)) {
      throw new BadRequestException('Stage names cannot be blank');
    }
    const seen = new Set<string>();
    for (const name of names) {
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) {
        throw new BadRequestException(`Duplicate stage name: "${name}"`);
      }
      seen.add(key);
    }
    return names;
  }

  /** Null for owners (they see every pipeline), otherwise the person's own id. */
  private memberId(actor: Actor): string | null {
    return actor.user.role === 'owner' ? null : actor.user.id;
  }

  /**
   * Whose deals this person sees: the Owner every deal, managers and staff only
   * the deals they own (not unassigned ones, not other people's).
   */
  private dealScope(actor: Actor): DealScope {
    return this.memberId(actor);
  }

  private inScope(actor: Actor, deal: { ownerId: string | null }): boolean {
    const scope = this.dealScope(actor);
    return scope === null || deal.ownerId === scope;
  }

  /** A deal is visible if it's in scope and its pipeline is too. */
  private async canSeeDeal(
    tx: TenantTx,
    actor: Actor,
    deal: { pipelineId: string; ownerId: string | null },
  ): Promise<boolean> {
    if (!this.inScope(actor, deal)) return false;
    return this.canSee(tx, actor, deal.pipelineId);
  }

  /**
   * Where a moved card goes in the stage's full order. `position` counts the
   * cards this person sees, so for a scoped person it lands just before their
   * card at that index (or at the end of the stage), leaving cards they
   * can't see in place.
   */
  private dropIndex(
    actor: Actor,
    stage: { id: string; ownerId: string | null }[],
    position: number | undefined,
  ): number {
    const scope = this.dealScope(actor);
    const visible =
      scope === null
        ? stage.map((_, index) => index)
        : stage.flatMap((row, index) => (row.ownerId === scope ? [index] : []));
    const at = Math.min(Math.max(position ?? visible.length, 0), visible.length);
    return at < visible.length ? visible[at] : stage.length;
  }

  /** Pipeline access: owners always; everyone else needs a membership row. */
  private async canSee(tx: TenantTx, actor: Actor, pipelineId: string): Promise<boolean> {
    const userId = this.memberId(actor);
    return userId === null || this.crm.isPipelineMember(tx, pipelineId, userId);
  }

  /**
   * The pipeline, if this person may see it. A pipeline they have no access
   * to is reported as not found, so its existence doesn't leak.
   */
  private async findPipelineOrFail(
    tx: TenantTx,
    actor: Actor,
    id: string,
  ): Promise<CrmPipeline> {
    const pipeline = await this.crm.findPipeline(tx, id);
    if (!pipeline || !(await this.canSee(tx, actor, pipeline.id))) {
      throw new NotFoundException('Pipeline not found');
    }
    return pipeline;
  }

  /** The stage, if this person may see its pipeline. */
  private async findStageOrFail(tx: TenantTx, actor: Actor, id: string): Promise<CrmStage> {
    const stage = await this.crm.findStage(tx, id);
    if (!stage || !(await this.canSee(tx, actor, stage.pipelineId))) {
      throw new NotFoundException('Stage not found');
    }
    return stage;
  }
}
