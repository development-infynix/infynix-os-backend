import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { uploadToDisk } from '@nestjs/storage';
import { FILES_DISK } from '../storage/storage.options.js';
import type { AuthUser } from '../users/user.types.js';

/** The browser shrinks photos first, so this is only reached by unusual files. */
export const MAX_MEDIA_BYTES = 4 * 1024 * 1024;
export const MAX_THUMB_BYTES = 400 * 1024;

/** PNG, JPEG or WebP, into the company's own folder at a random key. */
export const mediaStorage = uploadToDisk({
  disk: FILES_DISK,
  contentTypes: ['image/png', 'image/jpeg', 'image/webp'],
  key: (file, req: { user?: AuthUser }) => {
    if (!req.user) throw new UnauthorizedException();
    return `tenants/${req.user.tenantId}/media/${randomUUID()}${file.extension}`;
  },
});
