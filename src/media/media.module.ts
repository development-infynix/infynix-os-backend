import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { MediaController } from './media.controller.js';
import { MediaPolicy } from './media.policy.js';
import { MediaRepository } from './media.repository.js';
import { MediaService } from './media.service.js';

@Module({
  imports: [TenancyModule, AccessModule],
  controllers: [MediaController],
  providers: [MediaRepository, MediaService, MediaPolicy],
  exports: [MediaRepository, MediaService],
})
export class MediaModule {}
