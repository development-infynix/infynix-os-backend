import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { FileInterceptor } from '@nestjs/platform-fastify/multipart';
import type { StoredUpload } from '@nestjs/storage';
import { cleanFileName } from '../reports/report-files.js';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import { TenantPolicy } from '../tenancy/tenant.policy.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { OrganisationImageQueryDto, RenameOrganisationImageDto, UpdateOrganisationDto } from './dto/organisation.dto.js';
import {
  logoStorage,
  MAX_LOGO_BYTES,
  MAX_ORGANISATION_IMAGE_BYTES,
  organisationImageStorage,
} from './organisation-files.js';
import { OrganisationService } from './organisation.service.js';

/** Admin › Manage › Organisation. Owner only, like the rest of Admin. */
@Controller('organisation')
export class OrganisationController {
  constructor(private readonly organisation: OrganisationService) {}

  @Get()
  @Can(TenantPolicy, 'administer')
  get(@CurrentActor() actor: Actor) {
    return this.organisation.get(actor);
  }

  @Patch()
  @Can(TenantPolicy, 'administer')
  update(@CurrentActor() actor: Actor, @Body() dto: UpdateOrganisationDto) {
    return this.organisation.update(actor, dto);
  }

  /** Multipart field `file`: PNG, JPEG or WebP, at most 512 KB. 413 too large, 415 other types. */
  @Post('logo')
  @Can(TenantPolicy, 'administer')
  @UseInterceptors(FileInterceptor('file', { storage: logoStorage, limits: { fileSize: MAX_LOGO_BYTES, files: 1 } }))
  setLogo(@CurrentActor() actor: Actor, @UploadedFile() file: StoredUpload | undefined) {
    if (!file) throw new BadRequestException('Choose an image to upload.');
    return this.organisation.setLogo(actor, file, cleanFileName(file.originalname));
  }

  @Delete('logo')
  @Can(TenantPolicy, 'administer')
  removeLogo(@CurrentActor() actor: Actor) {
    return this.organisation.removeLogo(actor);
  }

  /**
   * Adds a seal or signature (§4a): multipart field `file` (PNG, JPEG, WebP or
   * SVG, at most 512 KB), with `?kind=seal|signature&title=…`.
   */
  @Post('images')
  @Can(TenantPolicy, 'administer')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: organisationImageStorage,
      limits: { fileSize: MAX_ORGANISATION_IMAGE_BYTES, files: 1 },
    }),
  )
  addImage(
    @CurrentActor() actor: Actor,
    @Query() query: OrganisationImageQueryDto,
    @UploadedFile() file: StoredUpload | undefined,
  ) {
    if (!file) throw new BadRequestException('Choose an image to upload.');
    return this.organisation.addImage(actor, file, query.kind, query.title, cleanFileName(file.originalname));
  }

  @Patch('images/:id')
  @Can(TenantPolicy, 'administer')
  renameImage(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenameOrganisationImageDto,
  ) {
    return this.organisation.renameImage(actor, id, dto.title);
  }

  /** Removes it from use; the file is kept for documents that already printed it. */
  @Delete('images/:id')
  @Can(TenantPolicy, 'administer')
  archiveImage(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.organisation.archiveImage(actor, id);
  }
}
