import { BadRequestException, Body, Controller, Delete, Get, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { FileInterceptor } from '@nestjs/platform-fastify/multipart';
import type { StoredUpload } from '@nestjs/storage';
import { cleanFileName } from '../reports/report-files.js';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import { TenantPolicy } from '../tenancy/tenant.policy.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { UpdateOrganisationDto } from './dto/organisation.dto.js';
import { logoStorage, MAX_LOGO_BYTES } from './organisation-files.js';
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
}
