import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { uploadToDisk } from '@nestjs/storage';
import { FILES_DISK } from '../storage/storage.options.js';
import type { AuthUser } from '../users/user.types.js';
import { filePrefix } from './proposal.rules.js';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** Cover and page images: PNG, JPEG or WebP, into the company's own folder at a random key. */
export const proposalImageStorage = uploadToDisk({
  disk: FILES_DISK,
  contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
  key: (file, req: { user?: AuthUser }) => {
    if (!req.user) throw new UnauthorizedException();
    return `${filePrefix(req.user.tenantId)}${randomUUID()}${file.extension}`;
  },
});
