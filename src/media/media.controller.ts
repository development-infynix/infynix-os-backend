import { Can } from '@nestjs/authorization';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-fastify/multipart';
import type { StoredUpload } from '@nestjs/storage';
import { CurrentActor } from '../tenancy/actor.resolver.js';
import type { Actor } from '../tenancy/tenancy.types.js';
import { ArchiveMediaDto, ListMediaQuery, UploadMediaQuery } from './dto/media.dto.js';
import { MAX_MEDIA_BYTES, mediaStorage } from './media-files.js';
import { MediaPolicy } from './media.policy.js';
import { MediaService } from './media.service.js';

@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Get()
  @Can(MediaPolicy, 'use')
  list(@CurrentActor() actor: Actor, @Query() query: ListMediaQuery) {
    return this.media.list(actor, query);
  }

  /** Multipart `file` (PNG, JPEG or WebP, at most 4 MB) and an optional small `thumb`. */
  @Post()
  @Can(MediaPolicy, 'upload')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'file', maxCount: 1 },
        { name: 'thumb', maxCount: 1 },
      ],
      { storage: mediaStorage, limits: { fileSize: MAX_MEDIA_BYTES, files: 2 } },
    ),
  )
  upload(
    @CurrentActor() actor: Actor,
    @Query() query: UploadMediaQuery,
    @UploadedFiles() files: { file?: StoredUpload[]; thumb?: StoredUpload[] } | undefined,
  ) {
    const file = files?.file?.[0];
    if (!file) throw new BadRequestException('Choose an image to upload.');
    return this.media.add(actor, { ...query, file, thumb: files?.thumb?.[0] });
  }

  /** Takes an image out of Media, or puts it back. Documents that use it keep it. */
  @Patch(':id/archive')
  @HttpCode(204)
  @Can(MediaPolicy, 'upload')
  archive(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ArchiveMediaDto) {
    return this.media.setArchived(actor, id, dto.archived);
  }
}
