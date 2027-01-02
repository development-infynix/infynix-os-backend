import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-fastify/multipart';
import type { StoredUpload } from '@nestjs/storage';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { saveSchema } from './document.schema.js';
import {
  ArchiveProposalDto,
  AssignProposalDto,
  CreateProposalDto,
  CustomerSearchQuery,
  ListProposalsQuery,
  ProposalStatusDto,
} from './dto/proposals.dto.js';
import { mediaStorage, MAX_MEDIA_BYTES } from '../media/media-files.js';
import { MediaService } from '../media/media.service.js';
import { ProposalsPolicy } from './proposals.policy.js';
import { ProposalsService } from './proposals.service.js';

/** Quotes and proposals (docs/proposals-module.md §7). */
@Controller()
export class ProposalsController {
  constructor(
    private readonly proposals: ProposalsService,
    private readonly media: MediaService,
  ) {}

  @Get('proposals')
  @Can(ProposalsPolicy, 'use')
  list(@CurrentActor() actor: Actor, @Query() query: ListProposalsQuery) {
    return this.proposals.list(actor, query);
  }

  /** Declared before `proposals/:id`. */
  @Get('proposals/customers')
  @Can(ProposalsPolicy, 'create')
  customers(@CurrentActor() actor: Actor, @Query() query: CustomerSearchQuery) {
    return this.proposals.customers(actor, query.q);
  }

  @Get('proposals/people')
  @Can(ProposalsPolicy, 'assign')
  people(@CurrentActor() actor: Actor) {
    return this.proposals.people(actor);
  }

  @Get('crm/deals/:id/proposals')
  @Can(ProposalsPolicy, 'deal')
  forDeal(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.proposals.forDeal(actor, id);
  }

  @Post('proposals')
  @Can(ProposalsPolicy, 'create')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateProposalDto) {
    return this.proposals.create(actor, dto);
  }

  /** The editor's upload before Media; kept so a page opened before an update still works. Use POST /media. */
  @Post('proposals/images')
  @Can(ProposalsPolicy, 'create')
  @UseInterceptors(FileInterceptor('file', { storage: mediaStorage, limits: { fileSize: MAX_MEDIA_BYTES, files: 1 } }))
  upload(@CurrentActor() actor: Actor, @UploadedFile() file: StoredUpload | undefined) {
    if (!file) throw new BadRequestException('Choose an image to upload.');
    return this.media.add(actor, { file, folder: 'proposals' });
  }

  @Get('proposals/:id')
  @Can(ProposalsPolicy, 'use')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.proposals.get(actor, id);
  }

  @Get('proposals/:id/versions/:no')
  @Can(ProposalsPolicy, 'use')
  version(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('no', ParseIntPipe) no: number,
  ) {
    return this.proposals.version(actor, id, no);
  }

  /** The whole document, checked with Zod (`unknown` keeps the global class-validator pipe out of it). */
  @Put('proposals/:id')
  @Can(ProposalsPolicy, 'create')
  save(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = saveSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.') || 'document'}: ${issue.message}`),
      );
    }
    return this.proposals.save(actor, id, parsed.data);
  }

  @Post('proposals/:id/status')
  @HttpCode(200)
  @Can(ProposalsPolicy, 'send')
  setStatus(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProposalStatusDto) {
    return this.proposals.setStatus(actor, id, dto.status, dto.revision);
  }

  @Post('proposals/:id/duplicate')
  @Can(ProposalsPolicy, 'create')
  duplicate(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.proposals.duplicate(actor, id);
  }

  @Patch('proposals/:id/archive')
  @Can(ProposalsPolicy, 'archive')
  archive(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ArchiveProposalDto) {
    return this.proposals.setArchived(actor, id, dto.archived);
  }

  @Patch('proposals/:id/owner')
  @Can(ProposalsPolicy, 'assign')
  assign(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignProposalDto) {
    return this.proposals.assign(actor, id, dto.ownerId);
  }

  @Delete('proposals/:id')
  @HttpCode(204)
  @Can(ProposalsPolicy, 'create')
  remove(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.proposals.remove(actor, id);
  }
}
